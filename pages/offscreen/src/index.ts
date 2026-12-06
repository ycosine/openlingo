import { connectDoubao } from './providers/doubao.js';
import { connectElevenLabs } from './providers/elevenlabs.js';
import { connectGemini } from './providers/gemini.js';
import type { AsrStream, AsrStreamCallbacks } from './providers/types.js';
import type { AsrAuth, AsrDisplay, AsrPlaybackContext } from '@extension/shared';

interface StartMessage {
  target: 'offscreen';
  type: 'OL_ASR_OFFSCREEN_START';
  tabId: number;
  streamId: string;
  auth: AsrAuth;
  language: string;
  display: AsrDisplay;
  context: AsrPlaybackContext;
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

type InboundMessage = StartMessage | StopMessage | PauseMessage | ReanchorMessage | GetStateMessage | SetContextMessage;

interface ActiveCapture {
  tabId: number;
  display: AsrDisplay;
  mediaStream: MediaStream;
  audioContext: AudioContext;
  source: MediaStreamAudioSourceNode;
  worklet: AudioWorkletNode;
  silentGain: GainNode;
  asr: AsrStream | null;
  sessionId: string;
  context: AsrPlaybackContext;
  /** No stream should be open: user/video pause, or a silence auto-pause. */
  paused: boolean;
  /** Paused by the silence gate; audio coming back resumes the stream. */
  silencePaused: boolean;
  /** A resume was requested from the background and is still pending. */
  resumeRequested: boolean;
  lastSoundAt: number;
  /** Audio held while a stream is (re)connecting, oldest first. */
  backlog: ArrayBuffer[];
  stopping: boolean;
  status: string;
}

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

const updateState = (capture: ActiveCapture, status: string, error?: string, recoverable?: boolean): void => {
  capture.status = status;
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

const connectStream = (capture: ActiveCapture, auth: AsrAuth, language: string): void => {
  capture.asr?.close();
  capture.asr = null;
  capture.sessionId = crypto.randomUUID();
  capture.paused = true;
  capture.silencePaused = false;
  capture.resumeRequested = false;
  updateState(capture, 'reconnecting');

  const sessionId = capture.sessionId;
  const current = (): boolean => active === capture && capture.sessionId === sessionId && !capture.stopping;

  const stream = openStream(auth, language, {
    onOpen: () => {
      if (current()) updateState(capture, 'capturing');
    },
    onReady: () => {
      if (!current()) return;
      capture.paused = false;
      capture.lastSoundAt = Date.now();
      updateState(capture, 'listening');
      // Replay what was said while the stream was coming up.
      for (const chunk of capture.backlog.splice(0)) stream.sendAudio(chunk);
    },
    onPartial: text => {
      if (!current()) return;
      sendBackground({
        type: 'OL_ASR_OFFSCREEN_PARTIAL',
        tabId: capture.tabId,
        videoId: capture.context.videoId,
        sessionId,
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
        text: commit.text,
        words: commit.words,
        languageCode: commit.languageCode,
        anchorVideoTimeMs: capture.context.videoTimeMs,
        playbackRate: capture.context.playbackRate,
      });
    },
    onError: (message, recoverable) => {
      if (!current()) return;
      capture.paused = true;
      updateState(capture, 'error', message, recoverable);
    },
    onClose: () => {
      if (!current() || capture.paused) return;
      capture.paused = true;
      updateState(capture, 'error', 'Transcription connection closed', true);
    },
  });
  capture.asr = stream;
};

/** Close the provider stream but keep capturing (the tab stays audible). */
const pauseStream = (capture: ActiveCapture, bySilence: boolean): void => {
  capture.paused = true;
  capture.silencePaused = bySilence;
  capture.resumeRequested = false;
  capture.backlog.length = 0;
  capture.asr?.close();
  capture.asr = null;
  // Invalidate callbacks of the stream that was just closed.
  capture.sessionId = crypto.randomUUID();
  updateState(capture, 'paused');
};

const onAudioChunk = (capture: ActiveCapture, pcm: ArrayBuffer): void => {
  if (active !== capture || capture.stopping) return;
  const now = Date.now();
  // The silence gate only runs for side-panel sessions: overlay sessions are
  // paused and re-anchored by the page from the video's own play/pause events.
  const gated = capture.display === 'sidepanel';
  const sound = gated ? hasSound(pcm) : true;
  if (sound) capture.lastSoundAt = now;

  if (capture.asr?.ready && !capture.paused) {
    if (gated && now - capture.lastSoundAt > SILENCE_PAUSE_MS) {
      pauseStream(capture, true);
      return;
    }
    capture.asr.sendAudio(pcm);
    return;
  }

  if (!gated) return;

  if (capture.silencePaused) {
    if (!sound) return;
    // Sound is back: ask the background for fresh credentials and hold the
    // audio until the new stream is ready.
    if (!capture.resumeRequested) {
      capture.resumeRequested = true;
      sendBackground({ type: 'OL_ASR_OFFSCREEN_RESUME', tabId: capture.tabId });
    }
  } else if (capture.status !== 'reconnecting' && capture.status !== 'capturing') {
    return;
  }
  capture.backlog.push(pcm);
  if (capture.backlog.length > MAX_BACKLOG_CHUNKS) capture.backlog.shift();
};

const stopCapture = async (tabId?: number): Promise<void> => {
  const capture = active;
  if (!capture || (tabId !== undefined && capture.tabId !== tabId)) return;
  active = null;
  capture.stopping = true;
  capture.asr?.close();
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
    asr: null,
    sessionId: crypto.randomUUID(),
    context: message.context,
    paused: true,
    silencePaused: false,
    resumeRequested: false,
    lastSoundAt: Date.now(),
    backlog: [],
    stopping: false,
    status: 'capturing',
  };
  active = capture;
  updateState(capture, 'capturing');

  // The tab was closed or the capture revoked: nothing left to transcribe.
  for (const track of mediaStream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (active === capture) void stopCapture(capture.tabId);
    });
  }

  worklet.port.onmessage = event => onAudioChunk(capture, event.data as ArrayBuffer);

  connectStream(capture, message.auth, message.language);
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
    if (active?.tabId === pause.tabId) pauseStream(active, false);
    sendResponse({ ok: true });
    return false;
  }
  if (message.type === 'OL_ASR_OFFSCREEN_REANCHOR') {
    const reanchor = message as ReanchorMessage;
    if (!active || active.tabId !== reanchor.tabId) {
      sendResponse({ ok: false, message: 'No active capture' });
      return false;
    }
    if (reanchor.context) active.context = reanchor.context;
    const backlog = active.backlog.splice(0);
    connectStream(active, reanchor.auth, reanchor.language);
    active.backlog.push(...backlog);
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
            status: active.status,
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
