import {
  ASR_PROVIDER_LABELS,
  MIC_PERMISSION_ERROR,
  sidePanelMediaKey,
  useStorage,
  withSuspense,
} from '@extension/shared';
import { asrCredentialsStorage, hasAsrCredentials, translationSettingsStorage } from '@extension/storage';
import { LiveTranslator } from '@src/live-translator';
import { buildTranscriptText, formatClock, isEcho, partialSlice } from '@src/transcript';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  AsrMicState,
  AsrPanelEvent,
  AsrPrepareResponse,
  AsrSessionState,
  AsrStartResponse,
  AsrTranscriptSegment,
  AsrTranscriptSnapshot,
} from '@extension/shared';
import type { ViewMode } from '@src/transcript';

/** Provisional translation of the utterance still being spoken. */
const PARTIAL_TRANSLATE_INTERVAL_MS = 1200;
const PARTIAL_TRANSLATE_MIN_CHARS = 12;
const PARTIAL_TRANSLATE_MAX_CHARS = 280;
/** Auto-follow the newest line only while the reader is near the bottom. */
const FOLLOW_THRESHOLD_PX = 90;
/** Translate at most this many past segments when the panel (re)opens. */
const BACKFILL_SEGMENTS = 300;

const FONT_SIZES = [12, 13, 15, 17, 20] as const;

const readPreference = <T extends string | number>(key: string, fallback: T, allowed: readonly T[]): T => {
  try {
    const raw = localStorage.getItem(key);
    const value = (typeof fallback === 'number' ? Number(raw) : raw) as T;
    return allowed.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
};

const statusLabel = (state: AsrSessionState | null): string => {
  if (!state || state.status === 'idle') return 'Not listening';
  const provider = state.provider ? ASR_PROVIDER_LABELS[state.provider] : 'Speech recognition';
  if (state.status === 'error') return state.error || 'Transcription error';
  if (state.status === 'listening') return `Listening · ${provider}`;
  if (state.status === 'paused') return 'Paused — waiting for sound';
  if (state.status === 'reconnecting') return 'Reconnecting…';
  return `Starting · ${provider}`;
};

const dotClass = (state: AsrSessionState | null): string => {
  if (!state || state.status === 'idle') return 'dot';
  if (state.status === 'error') return 'dot error';
  if (state.status === 'listening') return 'dot live';
  return 'dot busy';
};

const segmentKey = (segment: AsrTranscriptSegment): string => `s${segment.id}`;

/** Join class names, skipping falsy ones. */
const cx = (...names: Array<string | false | null | undefined>): string => names.filter(Boolean).join(' ');

const micLabel = (mic: AsrMicState | null, enabled: boolean, running: boolean): string => {
  if (!enabled) return '';
  if (!running || !mic) return 'Mic on';
  if (mic.status === 'error') return mic.error === MIC_PERMISSION_ERROR ? 'Mic needs permission' : 'Mic error';
  if (mic.status === 'listening') return 'Mic listening';
  if (mic.status === 'paused') return 'Mic idle';
  return 'Mic starting…';
};

const MIC_PERMISSION_URL = 'side-panel/index.html?mic=1';

const setMicSetting = (enabled: boolean): Promise<void> =>
  translationSettingsStorage.set(prev => ({
    ...prev,
    videoSubtitles: { ...prev.videoSubtitles, asrMicEnabled: enabled },
  }));

/**
 * Full-tab page that asks for microphone access. Chrome cannot show the
 * permission prompt from the side panel or the offscreen document, so the
 * grant has to happen in a regular tab of the extension; it then applies to
 * every extension page.
 */
const MicPermission = () => {
  const [phase, setPhase] = useState<'asking' | 'granted' | 'denied'>('asking');

  const request = useCallback(async () => {
    setPhase('asking');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      await setMicSetting(true);
      await chrome.runtime.sendMessage({ type: 'OL_ASR_SET_MIC', enabled: true }).catch(() => undefined);
      setPhase('granted');
      window.setTimeout(() => window.close(), 1500);
    } catch {
      setPhase('denied');
    }
  }, []);

  useEffect(() => {
    void request();
  }, [request]);

  return (
    <div className="empty" style={{ maxWidth: 460, margin: '80px auto' }}>
      <h2>Microphone access for OpenLingo</h2>
      {phase === 'asking' &&
        'Choose “Allow” in the browser prompt so your own voice can be added to the live transcript.'}
      {phase === 'granted' &&
        'Microphone enabled. You can close this tab — your lines will appear as “Me” in the side panel.'}
      {phase === 'denied' && (
        <>
          Microphone access was blocked. Allow it from the icon in the address bar, then try again.
          <div style={{ marginTop: 12 }}>
            <button type="button" className="primary" onClick={() => void request()}>
              Try again
            </button>
          </div>
        </>
      )}
    </div>
  );
};

const SidePanel = () => {
  const settings = useStorage(translationSettingsStorage);
  const credentials = useStorage(asrCredentialsStorage);
  const provider = settings.videoSubtitles.asrProvider;
  const providerReady = hasAsrCredentials(provider, credentials);

  const [state, setState] = useState<AsrSessionState | null>(null);
  const [segments, setSegments] = useState<AsrTranscriptSegment[]>([]);
  const [partial, setPartial] = useState('');
  const [partialMe, setPartialMe] = useState('');
  const [mic, setMic] = useState<AsrMicState | null>(null);
  const micEnabled = settings.videoSubtitles.asrMicEnabled;
  const [, setTranslationTick] = useState(0);
  const [notice, setNotice] = useState('');
  const [starting, setStarting] = useState(false);
  const [following, setFollowing] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    readPreference<ViewMode>('ol-panel-view', 'both', ['both', 'translation', 'original']),
  );
  const [fontSize, setFontSize] = useState<number>(() => readPreference<number>('ol-panel-font', 13, FONT_SIZES));

  const scrollRef = useRef<HTMLDivElement>(null);
  const translatorRef = useRef<LiveTranslator | null>(null);
  const partialRef = useRef({ text: '', sentText: '', sentAt: 0, gen: 0, unitId: '', timer: 0 });
  /** Preview shown under a just-committed segment until its own translation lands. */
  const carriedRef = useRef<{ segmentId: number; text: string } | null>(null);
  const stateRef = useRef<AsrSessionState | null>(null);
  stateRef.current = state;

  const translationKey = `${settings.provider}|${settings.targetLang}|${settings.sourceLang}`;
  const wantTranslation = viewMode !== 'original';

  // One translator per (provider, target language): changing either makes
  // every existing translation stale.
  useEffect(() => {
    const translator = new LiveTranslator(
      () => setTranslationTick(tick => tick + 1),
      message => setNotice(`Translation unavailable — ${message}`),
    );
    translatorRef.current = translator;
    carriedRef.current = null;
    partialRef.current.unitId = '';
    partialRef.current.sentText = '';
    setTranslationTick(tick => tick + 1);
    return () => {
      translator.dispose();
      if (translatorRef.current === translator) translatorRef.current = null;
    };
  }, [translationKey]);

  // Translate committed segments (new ones as they arrive, recent history on open).
  useEffect(() => {
    const translator = translatorRef.current;
    if (!translator || !wantTranslation) return;
    for (const segment of segments.slice(-BACKFILL_SEGMENTS)) translator.translate(segmentKey(segment), segment.text);
  }, [segments, translationKey, wantTranslation]);

  const sendPartialTranslation = useCallback(() => {
    const translator = translatorRef.current;
    const live = partialRef.current;
    if (!translator) return;
    const slice = partialSlice(live.text, PARTIAL_TRANSLATE_MAX_CHARS);
    if (slice.length < PARTIAL_TRANSLATE_MIN_CHARS || slice === live.sentText) return;
    const elapsed = Date.now() - live.sentAt;
    if (elapsed < PARTIAL_TRANSLATE_INTERVAL_MS) {
      if (!live.timer) {
        live.timer = window.setTimeout(() => {
          live.timer = 0;
          sendPartialTranslation();
        }, PARTIAL_TRANSLATE_INTERVAL_MS - elapsed);
      }
      return;
    }
    live.gen += 1;
    live.unitId = `p${live.gen}`;
    live.sentText = slice;
    live.sentAt = Date.now();
    translator.translate(live.unitId, slice, { transient: true });
  }, []);

  const applyEvent = useCallback(
    (event: AsrPanelEvent) => {
      if (event.kind === 'state') {
        const current = stateRef.current;
        // Overlay (on-video) sessions belong to the page, not this panel.
        if (event.state.display === 'overlay') return;
        if (!event.state.display && event.state.status !== 'idle') return;
        if (event.state.status === 'idle' && current && current.tabId !== event.state.tabId) return;
        setState(
          event.state.status === 'idle' && current ? { ...current, status: 'idle', error: undefined } : event.state,
        );
        if (event.state.status === 'listening') setNotice('');
        if (event.state.status === 'idle') {
          setMic(null);
          setPartialMe('');
        }
        return;
      }
      if (event.kind === 'cleared') {
        setSegments([]);
        setPartial('');
        setPartialMe('');
        carriedRef.current = null;
        return;
      }
      if (event.kind === 'mic') {
        setMic(event.mic.status === 'idle' ? null : event.mic);
        if (event.mic.status === 'idle') setPartialMe('');
        return;
      }
      if (event.kind === 'partial') {
        if (event.speaker === 'me') {
          setPartialMe(event.text);
          return;
        }
        partialRef.current.text = event.text;
        setPartial(event.text);
        if (wantTranslation) sendPartialTranslation();
        return;
      }
      // committed
      if (event.segment.speaker === 'me') {
        setPartialMe('');
        setSegments(prev => (prev.some(s => s.id === event.segment.id) ? prev : [...prev, event.segment]));
        return;
      }
      const live = partialRef.current;
      const translator = translatorRef.current;
      const preview = live.unitId ? (translator?.translations.get(live.unitId) ?? '') : '';
      if (preview) {
        if (translator && live.sentText === event.segment.text && translator.isFinal(live.unitId)) {
          // The preview already translated exactly this text; no second request.
          translator.adopt(segmentKey(event.segment), preview);
        } else {
          carriedRef.current = { segmentId: event.segment.id, text: preview };
        }
      }
      if (live.timer) {
        window.clearTimeout(live.timer);
        live.timer = 0;
      }
      live.text = '';
      live.sentText = '';
      live.unitId = '';
      setPartial('');
      setSegments(prev => (prev.some(s => s.id === event.segment.id) ? prev : [...prev, event.segment]));
    },
    [sendPartialTranslation, wantTranslation],
  );

  useEffect(() => {
    let cancelled = false;
    void (chrome.runtime.sendMessage({ type: 'OL_ASR_GET_TRANSCRIPT' }) as Promise<AsrTranscriptSnapshot>)
      .then(snapshot => {
        if (cancelled || !snapshot) return;
        setState(snapshot.state);
        setSegments(snapshot.segments);
        setPartial(snapshot.partial);
        setPartialMe(snapshot.partialMe ?? '');
        setMic(snapshot.mic ?? null);
        partialRef.current.text = snapshot.partial;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const listener = (raw: unknown): undefined => {
      if (!raw || typeof raw !== 'object' || (raw as { type?: string }).type !== 'OL_ASR_EVENT') return;
      applyEvent(raw as AsrPanelEvent);
    };
    chrome.runtime.onMessage.addListener(listener);
    return () => chrome.runtime.onMessage.removeListener(listener);
  }, [applyEvent]);

  // Stick to the newest line unless the reader scrolled up to re-read.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && following) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX;
    if (nearBottom !== following) setFollowing(nearBottom);
  };

  const active = !!state && state.status !== 'idle';
  const running = active && state.status !== 'error';

  const onStart = async () => {
    setNotice('');
    setStarting(true);
    try {
      if (!chrome.tabCapture?.getMediaStreamId) throw new Error('Live transcription needs Chrome 116 or newer');
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab to listen to');
      const tabId = tab.id;
      const prepared = (await chrome.runtime.sendMessage({ type: 'OL_ASR_PREPARE', tabId })) as AsrPrepareResponse;
      if (!prepared?.ok) throw new Error(prepared?.message ?? 'Unable to prepare live transcription');
      const streamId = await new Promise<string>((resolve, reject) => {
        chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, id => {
          const error = chrome.runtime.lastError;
          if (error || !id) {
            // Chrome only lets an extension capture a tab it was invoked on.
            reject(
              new Error(
                `${error?.message ?? 'Chrome did not provide an audio stream'}. Click the OpenLingo toolbar icon on that tab and choose “Live transcript” there.`,
              ),
            );
          } else resolve(id);
        });
      });
      const response = (await chrome.runtime.sendMessage({
        type: 'OL_ASR_START',
        tabId,
        streamId,
        display: 'sidepanel',
        title: tab.title ?? '',
        context: { videoId: sidePanelMediaKey(tabId), videoTimeMs: 0, playbackRate: 1 },
      })) as AsrStartResponse;
      if (!response?.ok) throw new Error(response?.message ?? 'Unable to start live transcription');
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const onStop = () => {
    if (!state) return;
    void chrome.runtime.sendMessage({ type: 'OL_ASR_STOP', tabId: state.tabId });
  };

  const translationOf = useCallback((segment: AsrTranscriptSegment): string => {
    const own = translatorRef.current?.translations.get(segmentKey(segment));
    if (own) return own;
    const carried = carriedRef.current;
    return carried && carried.segmentId === segment.id ? carried.text : '';
  }, []);

  const exportText = (): string => buildTranscriptText(segments, translationOf, viewMode);

  const onCopy = () => {
    void navigator.clipboard.writeText(exportText()).then(
      () => setNotice(''),
      () => setNotice('Could not copy to the clipboard'),
    );
  };

  const onDownload = () => {
    const blob = new Blob([exportText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `openlingo-transcript-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const onClear = () => {
    void chrome.runtime.sendMessage({ type: 'OL_ASR_CLEAR_TRANSCRIPT' });
    setSegments([]);
    setPartial('');
  };

  const openMicPermission = () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL(MIC_PERMISSION_URL) });
  };

  const onToggleMic = async () => {
    const next = !micEnabled;
    if (next) {
      // The grant can only be requested from a regular tab; that page turns
      // the microphone on once access is allowed.
      const permission = await navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then(status => status.state)
        .catch(() => 'prompt');
      if (permission !== 'granted') {
        openMicPermission();
        return;
      }
    }
    await setMicSetting(next);
    const response = (await chrome.runtime
      .sendMessage({ type: 'OL_ASR_SET_MIC', enabled: next })
      .catch(() => undefined)) as AsrStartResponse | undefined;
    if (response && !response.ok && response.message) setNotice(response.message);
  };

  const changeView = (mode: ViewMode) => {
    setViewMode(mode);
    localStorage.setItem('ol-panel-view', mode);
  };

  const stepFont = (delta: number) => {
    const index = Math.max(0, Math.min(FONT_SIZES.length - 1, FONT_SIZES.indexOf(fontSize as 13) + delta));
    setFontSize(FONT_SIZES[index]);
    localStorage.setItem('ol-panel-font', String(FONT_SIZES[index]));
  };

  const livePreview = partialRef.current.unitId
    ? (translatorRef.current?.translations.get(partialRef.current.unitId) ?? '')
    : '';
  const hasContent = segments.length > 0 || !!partial || !!partialMe;
  const micStatus = micLabel(mic, micEnabled, running);
  const micNeedsPermission = micEnabled && mic?.status === 'error' && mic.error === MIC_PERMISSION_ERROR;
  const micProblem = micEnabled && mic?.status === 'error' && !micNeedsPermission ? mic.error : '';

  return (
    <div className="panel">
      <div className="bar">
        <div className="bar-row">
          <div className="title">{state?.title || 'Live transcript'}</div>
          {running ? (
            <button type="button" onClick={onStop}>
              Stop
            </button>
          ) : providerReady ? (
            <button type="button" className="primary" disabled={starting} onClick={() => void onStart()}>
              {starting ? 'Starting…' : 'Listen to this tab'}
            </button>
          ) : (
            <button type="button" onClick={() => void chrome.runtime.openOptionsPage()}>
              Set up {ASR_PROVIDER_LABELS[provider]}
            </button>
          )}
        </div>
        <div className={cx('status', state?.status === 'error' && 'error')}>
          <span className={dotClass(state)} />
          <span>{statusLabel(state)}</span>
          {micStatus && <span className="mic-status">· {micStatus}</span>}
        </div>
        <div className="tools">
          <select value={viewMode} onChange={event => changeView(event.target.value as ViewMode)} title="What to show">
            <option value="both">Original + translation</option>
            <option value="translation">Translation only</option>
            <option value="original">Original only</option>
          </select>
          <button type="button" onClick={() => stepFont(-1)} title="Smaller text">
            A−
          </button>
          <button type="button" onClick={() => stepFont(1)} title="Larger text">
            A+
          </button>
          <button
            type="button"
            className={cx(micEnabled && 'on')}
            aria-pressed={micEnabled}
            onClick={() => void onToggleMic()}
            title="Also transcribe my microphone as “Me”. Headphones keep the other side out of it.">
            {micEnabled ? 'Mic: on' : 'Mic: off'}
          </button>
          <span className="spacer" />
          <button type="button" disabled={segments.length === 0} onClick={onCopy}>
            Copy
          </button>
          <button type="button" disabled={segments.length === 0} onClick={onDownload}>
            Save
          </button>
          <button type="button" disabled={!hasContent} onClick={onClear}>
            Clear
          </button>
        </div>
        {notice && <div className="notice">{notice}</div>}
        {micNeedsPermission && (
          <div className="notice">
            OpenLingo has no microphone access yet.{' '}
            <button type="button" onClick={openMicPermission}>
              Grant access
            </button>
          </div>
        )}
        {micProblem && <div className="notice">Microphone: {micProblem}</div>}
      </div>

      <div className="body">
        <div className="scroll" ref={scrollRef} onScroll={onScroll} style={{ fontSize }}>
          {!hasContent && (
            <div className="empty">
              <h2>Live transcript with translation</h2>
              Play a video, join a meeting or open a podcast in a tab, then press <b>Listen to this tab</b>. What is
              said appears here line by line, translated into your target language ({settings.targetLang}). Works on any
              site — Google Meet, Zoom, Teams, YouTube, Bilibili…
              {!providerReady && (
                <div className="notice">
                  {ASR_PROVIDER_LABELS[provider]} is selected for speech recognition but has no credentials yet.
                </div>
              )}
            </div>
          )}
          {segments.map(segment => {
            const translation = wantTranslation ? translationOf(segment) : '';
            const showTranslation = !!translation && !isEcho(segment.text, translation);
            const final = translatorRef.current?.isFinal(segmentKey(segment)) ?? false;
            const showSource = viewMode !== 'translation' || !showTranslation;
            return (
              <div className={cx('segment', segment.speaker === 'me' && 'me')} key={segment.id}>
                <div className="time">
                  {formatClock(segment.at)}
                  {segment.speaker === 'me' && <span className="who">Me</span>}
                </div>
                {showSource && <div className="source">{segment.text}</div>}
                {showTranslation && (
                  <div className={cx('translation', !showSource && 'solo', !final && 'provisional')}>{translation}</div>
                )}
              </div>
            );
          })}
          {partial && (
            <div className="segment live">
              {(viewMode !== 'translation' || !livePreview) && <div className="source">{partial}</div>}
              {wantTranslation && livePreview && <div className="translation provisional">{livePreview}</div>}
            </div>
          )}
          {partialMe && (
            <div className="segment live me">
              <div className="time">
                <span className="who">Me</span>
              </div>
              <div className="source">{partialMe}</div>
            </div>
          )}
        </div>
        {!following && hasContent && (
          <button
            type="button"
            className="jump primary"
            onClick={() => {
              setFollowing(true);
            }}>
            ↓ Latest
          </button>
        )}
      </div>
    </div>
  );
};

const isMicPermissionPage = new URLSearchParams(window.location.search).has('mic');

export default withSuspense(isMicPermissionPage ? MicPermission : SidePanel, <div />);
