import { connectDoubao } from './providers/doubao.js';
import { connectElevenLabs } from './providers/elevenlabs.js';
import { connectGemini } from './providers/gemini.js';
import type { AsrStream, AsrStreamCallbacks } from './providers/types.js';
import type { AsrAuth, AsrDisplay, AsrPlaybackContext, AsrSpeaker } from '@extension/shared';

interface StartMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_START';
  tabId: number;
  streamId: string;
  auth: AsrAuth;
  language: string;
  display: AsrDisplay;
  context: AsrPlaybackContext;
  /** Also transcribe the user's microphone as a second, "me" stream. */
  micAuth?: AsrAuth;
}

interface StopMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_STOP';
  tabId: number;
}

interface PauseMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_PAUSE';
  tabId: number;
}

interface ReanchorMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_REANCHOR';
  tabId: number;
  auth: AsrAuth;
  language: string;
  context?: AsrPlaybackContext;
  /** Which stream to reconnect; the tab's by default. */
  speaker?: AsrSpeaker;
}

interface MicMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_MIC';
  tabId: number;
  enabled: boolean;
  auth?: AsrAuth;
}

interface GetStateMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_GET_STATE';
  tabId: number;
}

interface SetContextMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_SET_CONTEXT';
  tabId: number;
  context: AsrPlaybackContext;
}

type InboundMessage =
  | StartMessage
  | StopMessage
  | PauseMessage
  | ReanchorMessage
  | MicMessage
  | GetStateMessage
  | SetContextMessage;

/** One recognition stream and its connection state: the tab's audio
 *  ("other") or the user's microphone ("me"). */
interface Channel {
  speaker: AsrSpeaker;
  asr: AsrStream | null;
  sessionId: string;
  /** No stream should be open: user/video pause, or a silence auto-pause. */
  paused: boolean;
  /** Paused by the silence gate (or a recoverable drop); sound resumes it. */
  silencePaused: boolean;
  /** A resume was requested from the background and is still pending. */
  resumeRequested: boolean;
  lastSoundAt: number;
  /** Audio held while a stream is (re)connecting, oldest first. */
  backlog: ArrayBuffer[];
  status: string;
}

interface MicCapture {
  channel: Channel;
  mediaStream: MediaStream;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
}

interface ActiveCapture {
  tabId: number;
  display: AsrDisplay;
  mediaStream: MediaStream;
  audioContext: AudioContext;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
  silentGain: GainNode;
  context: AsrPlaybackContext;
  language: string;
  tab: Channel;
  mic: MicCapture | null;
  stopping: boolean;
}

const newChannel = (speaker: AsrSpeaker): Channel => ({
  speaker,
  asr: null,
  sessionId: crypto.randomUUID(),
  paused: true,
  silencePaused: false,
  resumeRequested: false,
  lastSoundAt: Date.now(),
  backlog: [],
  status: 'capturing',
});

/** 200 ms chunks: stop streaming after this long without any sound, so a
 *  paused or silent tab doesn't keep a billed recognition session open. */
const SILENCE_PAUSE_MS = 25_000;
/** Peak below this (of 32768) counts as silence. */
const SILENCE_PEAK = 260;
/** Up to ~6 s of audio is replayed once a reconnecting stream is ready. */
const MAX_BACKLOG_CHUNKS = 30;

let active: ActiveCapture | null = null;

const sendBackground = (message: Record<string, unknown>): void => {
  chrome.runtime.sendMessage({ target: 'background', ...message }).catch(() => undefined);
};

/** Report a channel's status. The tab channel drives the session state; the
 *  microphone is an add-on whose problems must not end the session. */
const updateState = (
  capture: ActiveCapture,
  channel: Channel,
  status: string,
  error?: string,
  recoverable?: boolean,
): void => {
  channel.status = status;
  if (channel.speaker === 'me') {
    sendBackground({ type: 'OL_ASR_OFFSCREEN_MIC_STATE', tabId: capture.tabId, status, error });
    return;
  }
  sendBackground({
    type: 'OL_ASR_OFFSCREEN_STATE',
    tabId: capture.tabId,
    videoId: capture.context.videoId,
    status,
    error,
    recoverable,
  });
};

const hasSound = (pcm: ArrayBuffer): boolean => {
  const samples = new Int16Array(pcm);
  // A coarse scan is enough to tell speech/music from digital silence.
  for (let i = 0; i < samples.length; i += 8) {
    if (samples[i] > SILENCE_PEAK || samples[i] < -SILENCE_PEAK) return true;
  }
  return false;
};

const openStream = (auth: AsrAuth, language: string, callbacks: AsrStreamCallbacks): AsrStream => {
  if (auth.provider === 'gemini') return connectGemini(auth.apiKey, language, callbacks);
  if (auth.provider === 'doubao') return connectDoubao(callbacks);
  return connectElevenLabs(auth.token, language, callbacks);
};

const channelIsLive = (capture: ActiveCapture, channel: Channel): boolean =>
  active === capture && !capture.stopping && (channel === capture.tab || capture.mic?.channel === channel);

const connectStream = (capture: ActiveCapture, channel: Channel, auth: AsrAuth, language: string): void => {
  channel.asr?.close();
  channel.asr = null;
  channel.sessionId = crypto.randomUUID();
  channel.paused = true;
  channel.silencePaused = false;
  channel.resumeRequested = false;
  updateState(capture, channel, 'reconnecting');

  const sessionId = channel.sessionId;
  const current = (): boolean => channelIsLive(capture, channel) && channel.sessionId === sessionId;

  /** The stream is gone. The tab channel reports it (the page or background
   *  decides about reconnecting); the microphone just waits for the next
   *  sound when the drop is recoverable. */
  const onDropped = (message: string, recoverable: boolean): void => {
    channel.paused = true;
    if (channel.speaker === 'me' && recoverable) {
      channel.asr = null;
      channel.silencePaused = true;
      updateState(capture, channel, 'paused');
      return;
    }
    updateState(capture, channel, 'error', message, recoverable);
  };

  const stream = openStream(auth, language, {
    onOpen: () => {
      if (current()) updateState(capture, channel, 'capturing');
    },
    onReady: () => {
      if (!current()) return;
      channel.paused = false;
      channel.lastSoundAt = Date.now();
      updateState(capture, channel, 'listening');
      // Replay what was said while the stream was coming up.
      for (const chunk of channel.backlog.splice(0)) stream.sendAudio(chunk);
    },
    onPartial: text => {
      if (!current()) return;
      sendBackground({
        type: 'OL_ASR_OFFSCREEN_PARTIAL',
        tabId: capture.tabId,
        videoId: capture.context.videoId,
        sessionId,
        speaker: channel.speaker,
        text,
      });
    },
    onCommitted: commit => {
      if (!current()) return;
      sendBackground({
        type: 'OL_ASR_OFFSCREEN_COMMITTED',
        tabId: capture.tabId,
        videoId: capture.context.videoId,
        sessionId,
        speaker: channel.speaker,
        text: commit.text,
        words: commit.words,
        languageCode: commit.languageCode,
        anchorVideoTimeMs: capture.context.videoTimeMs,
        playbackRate: capture.context.playbackRate,
      });
    },
    onError: (message, recoverable) => {
      if (current()) onDropped(message, recoverable);
    },
    onClose: () => {
      if (current() && !channel.paused) onDropped('Transcription connection closed', true);
    },
  });
  channel.asr = stream;
};

/** Close the provider stream but keep capturing (the tab stays audible). */
const pauseStream = (capture: ActiveCapture, channel: Channel, bySilence: boolean): void => {
  channel.paused = true;
  channel.silencePaused = bySilence;
  channel.resumeRequested = false;
  channel.backlog.length = 0;
  channel.asr?.close();
  channel.asr = null;
  // Invalidate callbacks of the stream that was just closed.
  channel.sessionId = crypto.randomUUID();
  updateState(capture, channel, 'paused');
};

const onAudioChunk = (capture: ActiveCapture, channel: Channel, pcm: ArrayBuffer): void => {
  if (!channelIsLive(capture, channel)) return;
  const now = Date.now();
  // The silence gate runs for side-panel sessions and always for the
  // microphone (silent most of a meeting). Overlay sessions are paused and
  // re-anchored by the page from the video's own play/pause events.
  const gated = channel.speaker === 'me' || capture.display === 'sidepanel';
  const sound = gated ? hasSound(pcm) : true;
  if (sound) channel.lastSoundAt = now;

  if (channel.asr?.ready && !channel.paused) {
    if (gated && now - channel.lastSoundAt > SILENCE_PAUSE_MS) {
      pauseStream(capture, channel, true);
      return;
    }
    channel.asr.sendAudio(pcm);
    return;
  }

  if (!gated) return;

  if (channel.silencePaused) {
    if (!sound) return;
    // Sound is back: ask the background for fresh credentials and hold the
    // audio until the new stream is ready.
    if (!channel.resumeRequested) {
      channel.resumeRequested = true;
      sendBackground({ type: 'OL_ASR_OFFSCREEN_RESUME', tabId: capture.tabId, speaker: channel.speaker });
    }
  } else if (channel.status !== 'reconnecting' && channel.status !== 'capturing') {
    return;
  }
  channel.backlog.push(pcm);
  if (channel.backlog.length > MAX_BACKLOG_CHUNKS) channel.backlog.shift();
};

// ─── Microphone ("me") ──────────────────────────────────────────────────────

const stopMic = (capture: ActiveCapture, report = true): void => {
  const mic = capture.mic;
  if (!mic) return;
  capture.mic = null;
  mic.channel.asr?.close();
  mic.worklet.port.onmessage = null;
  mic.worklet.disconnect();
  mic.source.disconnect();
  for (const track of mic.mediaStream.getTracks()) track.stop();
  if (report) sendBackground({ type: 'OL_ASR_OFFSCREEN_MIC_STATE', tabId: capture.tabId, status: 'idle' });
};

const micErrorMessage = (err: unknown): string => {
  const name = (err as Error).name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'MIC_PERMISSION';
  if (name === 'NotFoundError') return 'No microphone found';
  return (err as Error).message || 'Unable to open the microphone';
};

/**
 * Transcribe the user's own voice as a second stream. Echo cancellation keeps
 * the tab's audio (played through the speakers) out of it; the mic is never
 * routed to the output.
 */
const startMic = async (capture: ActiveCapture, auth: AsrAuth): Promise<void> => {
  stopMic(capture, false);
  let mediaStream: MediaStream;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
  } catch (err) {
    sendBackground({
      type: 'OL_ASR_OFFSCREEN_MIC_STATE',
      tabId: capture.tabId,
      status: 'error',
      error: micErrorMessage(err),
    });
    return;
  }
  if (active !== capture || capture.stopping) {
    for (const track of mediaStream.getTracks()) track.stop();
    return;
  }
  const source = capture.audioContext.createMediaStreamSource(mediaStream);
  const worklet = new AudioWorkletNode(capture.audioContext, 'openlingo-pcm-processor');
  source.connect(worklet);
  // The worklet only runs while it leads to the destination; the gain is 0.
  worklet.connect(capture.silentGain);

  const channel = newChannel('me');
  capture.mic = { channel, mediaStream, source, worklet };
  worklet.port.onmessage = event => onAudioChunk(capture, channel, event.data as ArrayBuffer);
  // People answer in their own language whatever the meeting's is: always auto-detect.
  connectStream(capture, channel, auth, 'auto');
};

const stopCapture = async (tabId?: number): Promise<void> => {
  const capture = active;
  if (!capture || (tabId !== undefined && capture.tabId !== tabId)) return;
  active = null;
  stopMic(capture, false);
  capture.stopping = true;
  capture.tab.asr?.close();
  capture.worklet.port.onmessage = null;
  capture.worklet.disconnect();
  capture.source.disconnect();
  capture.silentGain.disconnect();
  for (const track of capture.mediaStream.getTracks()) track.stop();
  await capture.audioContext.close().catch(() => undefined);
  sendBackground({
    type: 'OL_ASR_OFFSCREEN_STATE',
    tabId: capture.tabId,
    videoId: capture.context.videoId,
    status: 'idle',
  });
};

const startCapture = async (message: StartMessage): Promise<void> => {
  await stopCapture();
  const mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: message.streamId,
      },
    } as MediaTrackConstraints,
    video: false,
  });

  // Run the graph at the device's native rate so the re-routed playback keeps
  // full quality; the worklet downsamples its copy to 16 kHz for recognition.
  const audioContext = new AudioContext();
  await audioContext.audioWorklet.addModule(chrome.runtime.getURL('offscreen/pcm-worklet.js'));
  await audioContext.resume();

  const source = audioContext.createMediaStreamSource(mediaStream);
  const worklet = new AudioWorkletNode(audioContext, 'openlingo-pcm-processor');
  const silentGain = audioContext.createGain();
  silentGain.gain.value = 0;

  // Tab capture mutes the original tab output. Reconnect the captured stream so
  // the viewer continues to hear the tab while recognition runs.
  source.connect(audioContext.destination);
  source.connect(worklet);
  worklet.connect(silentGain);
  silentGain.connect(audioContext.destination);

  const capture: ActiveCapture = {
    tabId: message.tabId,
    display: message.display,
    mediaStream,
    audioContext,
    source,
    worklet,
    silentGain,
    context: message.context,
    language: message.language,
    tab: newChannel('other'),
    mic: null,
    stopping: false,
  };
  active = capture;
  updateState(capture, capture.tab, 'capturing');

  // The tab was closed or the capture revoked: nothing left to transcribe.
  for (const track of mediaStream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (active === capture) void stopCapture(capture.tabId);
    });
  }

  worklet.port.onmessage = event => onAudioChunk(capture, capture.tab, event.data as ArrayBuffer);

  connectStream(capture, capture.tab, message.auth, message.language);
  if (message.micAuth && message.display === 'sidepanel') void startMic(capture, message.micAuth);
};

chrome.runtime.onMessage.addListener((raw: unknown, _sender, sendResponse) => {
  if (!raw || typeof raw !== 'object') return false;
  const message = raw as Partial<InboundMessage>;
  if (message.target !== 'offscreen') return false;

  if (message.type === 'OL_ASR_OFFSCREEN_START') {
    void startCapture(message as StartMessage)
      .then(() => sendResponse({ ok: true }))
      .catch(err => {
        const start = message as StartMessage;
        sendBackground({
          type: 'OL_ASR_OFFSCREEN_STATE',
          tabId: start.tabId,
          videoId: start.context.videoId,
          status: 'error',
          error: (err as Error).message,
        });
        sendResponse({ ok: false, message: (err as Error).message });
      });
    return true;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_STOP') {
    void stopCapture((message as StopMessage).tabId).then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_PAUSE') {
    const pause = message as PauseMessage;
    if (active?.tabId === pause.tabId) pauseStream(active, active.tab, false);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_REANCHOR') {
    const reanchor = message as ReanchorMessage;
    if (!active || active.tabId !== reanchor.tabId) {
      sendResponse({ ok: false, message: 'No active capture' });
      return false;
    }
    const channel = reanchor.speaker === 'me' ? active.mic?.channel : active.tab;
    if (!channel) {
      sendResponse({ ok: false, message: 'Microphone is off' });
      return false;
    }
    if (reanchor.context) active.context = reanchor.context;
    // Audio buffered while waiting for this reconnect is replayed once ready.
    connectStream(active, channel, reanchor.auth, channel.speaker === 'me' ? 'auto' : reanchor.language);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_MIC') {
    const mic = message as MicMessage;
    if (!active || active.tabId !== mic.tabId || active.display !== 'sidepanel') {
      sendResponse({ ok: false, message: 'No side-panel session is running' });
      return false;
    }
    if (mic.enabled && mic.auth) void startMic(active, mic.auth);
    else stopMic(active);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_SET_CONTEXT') {
    const sync = message as SetContextMessage;
    if (active?.tabId === sync.tabId) active.context = sync.context;
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_GET_STATE') {
    const query = message as GetStateMessage;
    sendResponse(
      active?.tabId === query.tabId
        ? {
            tabId: active.tabId,
            videoId: active.context.videoId,
            status: active.tab.status,
            display: active.display,
          }
        : {
            tabId: query.tabId,
            videoId: '',
            status: 'idle',
          },
    );
    return false;
  }
  return false;
});
