import { ASR_PROVIDER_LABELS, sidePanelMediaKey } from '@extension/shared';
import { asrCredentialsStorage, hasAsrCredentials, translationSettingsStorage } from '@extension/storage';
import type {
  AsrAuth,
  AsrCommittedEvent,
  AsrDisplay,
  AsrMicState,
  AsrPanelEvent,
  AsrPlaybackContext,
  AsrPrepareResponse,
  AsrProviderId,
  AsrSessionState,
  AsrSpeaker,
  AsrStartResponse,
  AsrTranscriptSegment,
  AsrTranscriptSnapshot,
  AsrWord,
  YouTubeAsrContext,
} from '@extension/shared';
import type { AsrCredentialsType } from '@extension/storage';

interface PreparedAuth {
  auth: AsrAuth;
  expiresAt: number;
}

interface PrepareMessage {
  type: 'OL_ASR_PREPARE';
  tabId: number;
}

interface ValidateMessage {
  type: 'OL_ASR_VALIDATE';
  provider?: AsrProviderId;
  /** Unsaved credentials to test; falls back to what is stored. */
  credentials?: Partial<AsrCredentialsType>;
  /** Legacy: ElevenLabs key only. */
  apiKey?: string;
}

interface StartMessage {
  type: 'OL_ASR_START';
  tabId: number;
  streamId: string;
  context: AsrPlaybackContext;
  display?: AsrDisplay;
  title?: string;
}

interface StopMessage {
  type: 'OL_ASR_STOP';
  tabId?: number;
}

interface StateMessage {
  type: 'OL_ASR_GET_STATE';
  tabId: number;
}

interface PauseMessage {
  type: 'OL_ASR_PAUSE';
}

interface ReanchorMessage {
  type: 'OL_ASR_REANCHOR';
  context: AsrPlaybackContext;
}

interface TranscriptMessage {
  type: 'OL_ASR_GET_TRANSCRIPT';
}

interface ClearTranscriptMessage {
  type: 'OL_ASR_CLEAR_TRANSCRIPT';
}

/** Apply the "transcribe my microphone" setting to the running session. */
interface SetMicMessage {
  type: 'OL_ASR_SET_MIC';
  enabled: boolean;
}

interface OffscreenStateMessage {
  target: 'background';
  type: 'OL_ASR_OFFSCREEN_STATE';
  tabId: number;
  videoId: string;
  status: AsrSessionState['status'];
  error?: string;
  recoverable?: boolean;
}

interface OffscreenPartialMessage {
  target: 'background';
  type: 'OL_ASR_OFFSCREEN_PARTIAL';
  tabId: number;
  videoId: string;
  sessionId: string;
  speaker?: AsrSpeaker;
  text: string;
}

interface OffscreenCommittedMessage {
  target: 'background';
  type: 'OL_ASR_OFFSCREEN_COMMITTED';
  tabId: number;
  videoId: string;
  sessionId: string;
  speaker?: AsrSpeaker;
  text: string;
  words: AsrWord[];
  languageCode?: string;
  anchorVideoTimeMs: number;
  playbackRate: number;
}

interface OffscreenResumeMessage {
  target: 'background';
  type: 'OL_ASR_OFFSCREEN_RESUME';
  tabId: number;
  speaker?: AsrSpeaker;
}

interface OffscreenMicStateMessage {
  target: 'background';
  type: 'OL_ASR_OFFSCREEN_MIC_STATE';
  tabId: number;
  status: AsrSessionState['status'];
  error?: string;
}

type IncomingMessage =
  | PrepareMessage
  | ValidateMessage
  | StartMessage
  | StopMessage
  | StateMessage
  | PauseMessage
  | ReanchorMessage
  | TranscriptMessage
  | ClearTranscriptMessage
  | SetMicMessage
  | OffscreenStateMessage
  | OffscreenPartialMessage
  | OffscreenCommittedMessage
  | OffscreenResumeMessage
  | OffscreenMicStateMessage;

/** What a running session was started with; needed to reconnect it. */
interface SessionMeta {
  display: AsrDisplay;
  provider: AsrProviderId;
  title?: string;
  /** Consecutive automatic reconnects (side-panel sessions). */
  autoReconnects: number;
}

/** Side-panel transcript of the active session, kept so the panel can be
 *  closed and reopened without losing what was said. */
interface Transcript {
  tabId: number;
  segments: AsrTranscriptSegment[];
  partial: string;
  partialMe: string;
  nextId: number;
}

const MAX_TRANSCRIPT_SEGMENTS = 2000;
/** Cap consecutive automatic reconnects after recoverable stream drops. */
const MAX_AUTO_RECONNECTS = 4;
const AUTO_RECONNECT_DELAY_MS = 800;

const preparedAuths = new Map<number, PreparedAuth>();
const states = new Map<number, AsrSessionState>();
const metas = new Map<number, SessionMeta>();
let transcript: Transcript | null = null;
/** Microphone stream of the active side-panel session, if it has one. */
let micState: AsrMicState | null = null;
let activeTabId: number | null = null;
/** Tab whose capture is being (re)started. Replacing a capture makes the
 *  offscreen document report the old one as idle; that must not be mistaken
 *  for the new session ending. */
let startingTabId: number | null = null;
let creatingOffscreen: Promise<void> | null = null;

const preparedAuthKey = (tabId: number): string => `openlingo-asr-auth-${tabId}`;

const authIsFresh = (entry: PreparedAuth | undefined): entry is PreparedAuth =>
  !!entry && entry.expiresAt > Date.now() + 30_000;

const savePreparedAuth = async (tabId: number, entry: PreparedAuth): Promise<void> => {
  preparedAuths.set(tabId, entry);
  await chrome.storage.session.set({ [preparedAuthKey(tabId)]: entry });
};

const loadPreparedAuth = async (tabId: number): Promise<PreparedAuth | undefined> => {
  const memory = preparedAuths.get(tabId);
  if (authIsFresh(memory)) return memory;
  const stored = await chrome.storage.session.get(preparedAuthKey(tabId));
  const entry = stored[preparedAuthKey(tabId)] as PreparedAuth | undefined;
  if (authIsFresh(entry)) {
    preparedAuths.set(tabId, entry);
    return entry;
  }
  return undefined;
};

const removePreparedAuth = async (tabId: number): Promise<void> => {
  preparedAuths.delete(tabId);
  await chrome.storage.session.remove(preparedAuthKey(tabId));
};

// ─── Provider credentials ───────────────────────────────────────────────────

const requestElevenLabsToken = async (apiKey: string): Promise<string> => {
  const key = apiKey.trim();
  if (!key) throw new Error('ElevenLabs API key is not configured');
  const response = await fetch('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe', {
    method: 'POST',
    headers: { 'xi-api-key': key },
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`ElevenLabs ${response.status}: ${detail || response.statusText}`);
  }
  const data = (await response.json()) as { token?: string };
  if (!data.token) throw new Error('ElevenLabs did not return a single-use token');
  return data.token;
};

const DOUBAO_HEADER_RULE_ID = 7101;

/**
 * Doubao authenticates the WebSocket upgrade with custom headers, which page
 * JavaScript cannot set. A session-scoped declarativeNetRequest rule adds them
 * to requests for that one endpoint.
 */
const installDoubaoHeaders = async (credentials: AsrCredentialsType): Promise<void> => {
  if (!chrome.declarativeNetRequest?.updateSessionRules) {
    throw new Error('Doubao transcription needs the declarativeNetRequest permission (Chrome only)');
  }
  const set = (header: string, value: string) => ({
    header,
    operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
    value,
  });
  const apiKey = credentials.doubaoApiKey.trim();
  const requestHeaders = [
    ...(apiKey
      ? [set('X-Api-Key', apiKey)]
      : [
          set('X-Api-App-Key', credentials.doubaoAppId.trim()),
          set('X-Api-Access-Key', credentials.doubaoAccessToken.trim()),
        ]),
    set('X-Api-Resource-Id', credentials.doubaoResourceId.trim()),
    set('X-Api-Connect-Id', crypto.randomUUID()),
    set('X-Api-Request-Id', crypto.randomUUID()),
    set('X-Api-Sequence', '-1'),
  ];
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [DOUBAO_HEADER_RULE_ID],
    addRules: [
      {
        id: DOUBAO_HEADER_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders,
        },
        condition: {
          urlFilter: '||openspeech.bytedance.com/api/v3/sauc/',
          resourceTypes: ['websocket' as chrome.declarativeNetRequest.ResourceType],
        },
      },
    ],
  });
};

const removeDoubaoHeaders = async (): Promise<void> => {
  await chrome.declarativeNetRequest
    ?.updateSessionRules({ removeRuleIds: [DOUBAO_HEADER_RULE_ID] })
    .catch(() => undefined);
};

const currentProvider = async (): Promise<AsrProviderId> =>
  (await translationSettingsStorage.get()).videoSubtitles.asrProvider;

/** Obtain whatever the offscreen document needs to open a stream right now. */
const resolveAuth = async (
  provider: AsrProviderId,
  credentials: AsrCredentialsType,
): Promise<{ auth: AsrAuth; ttlMs: number }> => {
  if (!hasAsrCredentials(provider, credentials)) {
    throw new Error(`Add ${ASR_PROVIDER_LABELS[provider]} credentials in Options`);
  }
  if (provider === 'gemini') {
    return { auth: { provider, apiKey: credentials.geminiApiKey.trim() }, ttlMs: 24 * 60 * 60_000 };
  }
  if (provider === 'doubao') {
    await installDoubaoHeaders(credentials);
    return { auth: { provider }, ttlMs: 24 * 60 * 60_000 };
  }
  // ElevenLabs single-use tokens live for 15 minutes.
  return {
    auth: { provider, token: await requestElevenLabsToken(credentials.elevenlabsApiKey) },
    ttlMs: 14 * 60_000,
  };
};

const validate = async (message: ValidateMessage): Promise<{ ok: boolean; message?: string }> => {
  const provider = message.provider ?? 'elevenlabs';
  const stored = await asrCredentialsStorage.get();
  const credentials: AsrCredentialsType = {
    ...stored,
    ...message.credentials,
    ...(message.apiKey !== undefined ? { elevenlabsApiKey: message.apiKey } : {}),
  };
  if (!hasAsrCredentials(provider, credentials)) return { ok: false, message: 'Credentials are incomplete' };
  if (provider === 'elevenlabs') {
    await requestElevenLabsToken(credentials.elevenlabsApiKey);
    return { ok: true };
  }
  if (provider === 'gemini') {
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      headers: { 'x-goog-api-key': credentials.geminiApiKey.trim() },
    });
    if (response.ok) return { ok: true };
    const detail = await response.text().catch(() => '');
    return { ok: false, message: `Gemini ${response.status}: ${detail.slice(0, 200) || response.statusText}` };
  }
  // Doubao has no cheap auth endpoint; the key is exercised on first use.
  return { ok: true, message: 'Saved — Doubao credentials are checked when transcription starts' };
};

const ensureOffscreen = async (): Promise<void> => {
  if (!chrome.offscreen) throw new Error('Live transcription requires Chrome 116 or newer');
  if (await chrome.offscreen.hasDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: 'offscreen/index.html',
        reasons: [chrome.offscreen.Reason.USER_MEDIA],
        justification: 'Capture the current tab audio for user-initiated live transcription',
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
};

const prepare = async (tabId: number): Promise<AsrPrepareResponse> => {
  if (!chrome.tabCapture || !chrome.offscreen) {
    return { ok: false, message: 'Live transcription requires Chrome 116 or newer' };
  }
  const provider = await currentProvider();
  const credentials = await asrCredentialsStorage.get();
  if (!hasAsrCredentials(provider, credentials)) {
    return { ok: false, message: `Add ${ASR_PROVIDER_LABELS[provider]} credentials in Options` };
  }
  await ensureOffscreen();
  const current = await loadPreparedAuth(tabId);
  if (!authIsFresh(current) || current.auth.provider !== provider) {
    const { auth, ttlMs } = await resolveAuth(provider, credentials);
    await savePreparedAuth(tabId, { auth, expiresAt: Date.now() + ttlMs });
  }
  return { ok: true, prepared: true };
};

const broadcast = (event: AsrPanelEvent): void => {
  chrome.runtime.sendMessage(event).catch(() => undefined);
};

const publishState = (next: AsrSessionState): void => {
  const meta = metas.get(next.tabId);
  const state: AsrSessionState = meta
    ? { ...next, display: meta.display, provider: meta.provider, title: meta.title }
    : next;
  states.set(state.tabId, state);
  // Overlay sessions are rendered by the page; side-panel sessions by the panel.
  if (state.display !== 'sidepanel') {
    chrome.tabs.sendMessage(state.tabId, { type: 'YT_ASR_STATE', state }).catch(() => undefined);
  }
  broadcast({ type: 'OL_ASR_EVENT', kind: 'state', state });
};

const stop = async (tabId: number): Promise<void> => {
  await removePreparedAuth(tabId);
  if (activeTabId === tabId) activeTabId = null;
  if (chrome.offscreen && (await chrome.offscreen.hasDocument())) {
    await chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'OL_ASR_OFFSCREEN_STOP', tabId })
      .catch(() => undefined);
    // Nothing left to capture; don't keep the offscreen document alive.
    if (activeTabId === null) await chrome.offscreen.closeDocument().catch(() => undefined);
  }
  if (activeTabId === null) await removeDoubaoHeaders();
  micState = null;
  const current = states.get(tabId);
  if (current) publishState({ ...current, status: 'idle', error: undefined });
  metas.delete(tabId);
};

/** The audio stream's time origin is the moment ElevenLabs reports
 *  session_started, not when the start/reanchor request was issued. Re-read
 *  the playback position from the tab so word timestamps map accurately. */
const syncAnchor = async (tabId: number): Promise<void> => {
  const context = (await chrome.tabs.sendMessage(tabId, { type: 'YT_ASR_CONTEXT' }).catch(() => undefined)) as
    | YouTubeAsrContext
    | undefined;
  if (!context?.ok || !context.videoId) return;
  await chrome.runtime
    .sendMessage({
      target: 'offscreen',
      type: 'OL_ASR_OFFSCREEN_SET_CONTEXT',
      tabId,
      context: {
        videoId: context.videoId,
        videoTimeMs: context.videoTimeMs ?? 0,
        playbackRate: context.playbackRate ?? 1,
      },
    })
    .catch(() => undefined);
};

const start = async (message: StartMessage): Promise<AsrStartResponse> => {
  const prepared = await loadPreparedAuth(message.tabId);
  if (!authIsFresh(prepared)) {
    return { ok: false, message: 'Transcription preparation expired. Reopen the popup and try again.' };
  }
  // Stop whatever is running first (another tab, or this tab in the other
  // display mode) so its page/panel is told — stop() may close the offscreen
  // document.
  if (activeTabId !== null) await stop(activeTabId);
  await ensureOffscreen();

  await removePreparedAuth(message.tabId);
  activeTabId = message.tabId;
  startingTabId = message.tabId;
  const display: AsrDisplay = message.display ?? 'overlay';
  const context: AsrPlaybackContext =
    display === 'sidepanel'
      ? { videoId: sidePanelMediaKey(message.tabId), videoTimeMs: 0, playbackRate: 1 }
      : message.context;
  metas.set(message.tabId, {
    display,
    provider: prepared.auth.provider,
    title: message.title,
    autoReconnects: 0,
  });
  if (display === 'sidepanel' && transcript?.tabId !== message.tabId) {
    transcript = { tabId: message.tabId, segments: [], partial: '', partialMe: '', nextId: 0 };
    broadcast({ type: 'OL_ASR_EVENT', kind: 'cleared', tabId: message.tabId });
  }
  const settings = await translationSettingsStorage.get();
  // The microphone is an add-on: failing to authorize it must not block the session.
  const micAuth =
    display === 'sidepanel' && settings.videoSubtitles.asrMicEnabled
      ? await resolveAuth(prepared.auth.provider, await asrCredentialsStorage.get())
          .then(result => result.auth)
          .catch(() => undefined)
      : undefined;
  publishState({ tabId: message.tabId, videoId: context.videoId, status: 'capturing' });
  const response = (await chrome.runtime
    .sendMessage({
      target: 'offscreen',
      type: 'OL_ASR_OFFSCREEN_START',
      tabId: message.tabId,
      streamId: message.streamId,
      auth: prepared.auth,
      language: settings.videoSubtitles.youtubeAsrLanguage,
      display,
      context,
      micAuth,
    })
    .catch(() => undefined)) as AsrStartResponse | undefined;
  startingTabId = null;
  if (!response?.ok) {
    activeTabId = null;
    publishState({
      tabId: message.tabId,
      videoId: context.videoId,
      status: 'error',
      error: response?.message ?? 'Unable to start audio capture',
    });
    metas.delete(message.tabId);
    return { ok: false, message: response?.message ?? 'Unable to start audio capture' };
  }
  return { ok: true };
};

/** Open a fresh provider stream for a running capture. `context` re-anchors
 *  the video timeline (overlay sessions); omit it to keep the current one. */
const reanchor = async (
  tabId: number,
  context?: AsrPlaybackContext,
  speaker: AsrSpeaker = 'other',
): Promise<AsrStartResponse> => {
  const meta = metas.get(tabId);
  const provider = meta?.provider ?? (await currentProvider());
  const { auth } = await resolveAuth(provider, await asrCredentialsStorage.get());
  const settings = await translationSettingsStorage.get();
  if (speaker === 'other') {
    const videoId = context?.videoId ?? states.get(tabId)?.videoId ?? '';
    publishState({ tabId, videoId, status: 'reconnecting' });
  }
  return (await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'OL_ASR_OFFSCREEN_REANCHOR',
    tabId,
    auth,
    language: settings.videoSubtitles.youtubeAsrLanguage,
    context,
    speaker,
  })) as AsrStartResponse;
};

const publishMicState = (tabId: number, mic: AsrMicState): void => {
  micState = mic.status === 'idle' ? null : mic;
  broadcast({ type: 'OL_ASR_EVENT', kind: 'mic', tabId, mic });
};

/** Turn the microphone stream of the running side-panel session on or off. */
const setMic = async (enabled: boolean): Promise<AsrStartResponse> => {
  const tabId = activeTabId;
  const meta = tabId !== null ? metas.get(tabId) : undefined;
  // Nothing running: the setting alone decides for the next session.
  if (tabId === null || !meta || meta.display !== 'sidepanel') return { ok: true };
  let auth: AsrAuth | undefined;
  if (enabled) {
    try {
      auth = (await resolveAuth(meta.provider, await asrCredentialsStorage.get())).auth;
    } catch (err) {
      publishMicState(tabId, { status: 'error', error: (err as Error).message });
      return { ok: false, message: (err as Error).message };
    }
  } else if (transcript?.tabId === tabId) {
    transcript.partialMe = '';
  }
  return (await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'OL_ASR_OFFSCREEN_MIC',
    tabId,
    enabled,
    auth,
  })) as AsrStartResponse;
};

const reportReanchorFailure = (tabId: number, err: unknown): void => {
  publishState({
    tabId,
    videoId: states.get(tabId)?.videoId ?? '',
    status: 'error',
    error: (err as Error).message,
  });
};

/** Side-panel sessions have no page script driving reconnects (session time
 *  limits, network blips), so the background does it. */
const autoReconnect = (tabId: number): boolean => {
  const meta = metas.get(tabId);
  if (!meta || meta.display !== 'sidepanel' || meta.autoReconnects >= MAX_AUTO_RECONNECTS) return false;
  meta.autoReconnects += 1;
  setTimeout(() => {
    if (activeTabId !== tabId || states.get(tabId)?.status !== 'error') return;
    void reanchor(tabId).catch(err => reportReanchorFailure(tabId, err));
  }, AUTO_RECONNECT_DELAY_MS);
  return true;
};

const getState = async (tabId: number): Promise<AsrSessionState> => {
  const memory = states.get(tabId);
  if (memory && memory.status !== 'idle') return memory;
  if (chrome.offscreen && (await chrome.offscreen.hasDocument())) {
    const state = (await chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'OL_ASR_OFFSCREEN_GET_STATE', tabId })
      .catch(() => undefined)) as AsrSessionState | undefined;
    if (state) {
      const meta = metas.get(tabId);
      const merged = meta ? { ...state, display: meta.display, provider: meta.provider, title: meta.title } : state;
      states.set(tabId, merged);
      if (merged.status !== 'idle') activeTabId = tabId;
      return merged;
    }
  }
  return { tabId, videoId: '', status: 'idle' };
};

const isSidePanelSession = (tabId: number): boolean => metas.get(tabId)?.display === 'sidepanel';

const forwardPartial = (message: OffscreenPartialMessage): void => {
  if (isSidePanelSession(message.tabId)) {
    const speaker = message.speaker ?? 'other';
    if (transcript?.tabId === message.tabId) {
      if (speaker === 'me') transcript.partialMe = message.text;
      else transcript.partial = message.text;
    }
    broadcast({ type: 'OL_ASR_EVENT', kind: 'partial', tabId: message.tabId, text: message.text, speaker });
    return;
  }
  chrome.tabs
    .sendMessage(message.tabId, {
      type: 'YT_ASR_PARTIAL',
      videoId: message.videoId,
      sessionId: message.sessionId,
      text: message.text,
    })
    .catch(() => undefined);
};

const forwardCommitted = (message: OffscreenCommittedMessage): void => {
  if (isSidePanelSession(message.tabId)) {
    const text = message.text.replace(/\s+/g, ' ').trim();
    if (!text || transcript?.tabId !== message.tabId) return;
    const segment: AsrTranscriptSegment = {
      id: transcript.nextId,
      text,
      at: Date.now(),
      languageCode: message.languageCode,
      ...(message.speaker === 'me' ? { speaker: 'me' as const } : {}),
    };
    transcript.nextId += 1;
    if (message.speaker === 'me') transcript.partialMe = '';
    else transcript.partial = '';
    transcript.segments.push(segment);
    if (transcript.segments.length > MAX_TRANSCRIPT_SEGMENTS) transcript.segments.shift();
    broadcast({ type: 'OL_ASR_EVENT', kind: 'committed', tabId: message.tabId, segment });
    return;
  }
  const event: AsrCommittedEvent = {
    tabId: message.tabId,
    videoId: message.videoId,
    sessionId: message.sessionId,
    text: message.text,
    words: message.words,
    languageCode: message.languageCode,
    anchorVideoTimeMs: message.anchorVideoTimeMs,
    playbackRate: message.playbackRate,
  };
  chrome.tabs.sendMessage(message.tabId, { type: 'YT_ASR_COMMITTED', event }).catch(() => undefined);
};

const transcriptSnapshot = async (): Promise<AsrTranscriptSnapshot> => {
  const tabId = activeTabId ?? transcript?.tabId ?? null;
  const state = tabId !== null ? (states.get(tabId) ?? null) : null;
  return {
    state: state && (state.display === 'sidepanel' || state.status === 'idle') ? state : null,
    segments: transcript?.segments ?? [],
    partial: transcript?.partial ?? '',
    partialMe: transcript?.partialMe ?? '',
    mic: micState,
  };
};

export const registerAsrMessageHandlers = (): void => {
  chrome.runtime.onMessage.addListener((raw, sender, sendResponse) => {
    if (!raw || typeof raw !== 'object' || !('type' in raw)) return false;
    const message = raw as IncomingMessage;

    if ('target' in message && message.target === 'background') {
      if (message.type === 'OL_ASR_OFFSCREEN_STATE') {
        if (message.status === 'idle' && startingTabId === message.tabId) return false;
        const meta = metas.get(message.tabId);
        if (message.status === 'listening' && meta) meta.autoReconnects = 0;
        const reconnecting = message.status === 'error' && !!message.recoverable && autoReconnect(message.tabId);
        publishState(
          reconnecting
            ? { tabId: message.tabId, videoId: message.videoId, status: 'reconnecting' }
            : {
                tabId: message.tabId,
                videoId: message.videoId,
                status: message.status,
                error: message.error,
                recoverable: message.recoverable,
              },
        );
        if (message.status === 'idle') {
          if (activeTabId === message.tabId) activeTabId = null;
          metas.delete(message.tabId);
        }
        if (message.status === 'listening' && !isSidePanelSession(message.tabId)) void syncAnchor(message.tabId);
      } else if (message.type === 'OL_ASR_OFFSCREEN_RESUME') {
        // Sound came back after a silence auto-pause.
        if (message.speaker === 'me') {
          void reanchor(message.tabId, undefined, 'me').catch(err =>
            publishMicState(message.tabId, { status: 'error', error: (err as Error).message }),
          );
        } else {
          void reanchor(message.tabId).catch(err => reportReanchorFailure(message.tabId, err));
        }
      } else if (message.type === 'OL_ASR_OFFSCREEN_MIC_STATE') {
        if (activeTabId === message.tabId) {
          publishMicState(message.tabId, { status: message.status, error: message.error });
        }
      } else if (message.type === 'OL_ASR_OFFSCREEN_PARTIAL') {
        forwardPartial(message);
      } else if (message.type === 'OL_ASR_OFFSCREEN_COMMITTED') {
        forwardCommitted(message);
      }
      return false;
    }

    if (message.type === 'OL_ASR_PREPARE') {
      void prepare(message.tabId)
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, message: (err as Error).message }));
      return true;
    }
    if (message.type === 'OL_ASR_VALIDATE') {
      void validate(message)
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, message: (err as Error).message }));
      return true;
    }
    if (message.type === 'OL_ASR_GET_TRANSCRIPT') {
      void transcriptSnapshot().then(sendResponse);
      return true;
    }
    if (message.type === 'OL_ASR_SET_MIC') {
      void setMic(message.enabled)
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, message: (err as Error).message }));
      return true;
    }
    if (message.type === 'OL_ASR_CLEAR_TRANSCRIPT') {
      if (transcript) {
        transcript.segments = [];
        transcript.partial = '';
        transcript.partialMe = '';
        broadcast({ type: 'OL_ASR_EVENT', kind: 'cleared', tabId: transcript.tabId });
      }
      sendResponse({ ok: true });
      return false;
    }
    if (message.type === 'OL_ASR_START') {
      void start(message)
        .then(sendResponse)
        .catch(err => sendResponse({ ok: false, message: (err as Error).message }));
      return true;
    }
    if (message.type === 'OL_ASR_STOP') {
      const tabId = message.tabId ?? sender.tab?.id;
      if (tabId === undefined) {
        sendResponse({ ok: false, message: 'Missing tab id' });
        return false;
      }
      void stop(tabId).then(() => sendResponse({ ok: true }));
      return true;
    }
    if (message.type === 'OL_ASR_GET_STATE') {
      void getState(message.tabId).then(sendResponse);
      return true;
    }
    if (message.type === 'OL_ASR_PAUSE') {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return false;
      void chrome.runtime.sendMessage({ target: 'offscreen', type: 'OL_ASR_OFFSCREEN_PAUSE', tabId });
      return false;
    }
    if (message.type === 'OL_ASR_REANCHOR') {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return false;
      void reanchor(tabId, message.context).catch(err => reportReanchorFailure(tabId, err));
      return false;
    }
    return false;
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    if (activeTabId === tabId) void stop(tabId);
    void removePreparedAuth(tabId);
    states.delete(tabId);
    metas.delete(tabId);
  });
};
