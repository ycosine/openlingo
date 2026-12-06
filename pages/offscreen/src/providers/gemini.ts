import { bytesToBase64 } from './types.js';
import type { AsrStream, AsrStreamCallbacks } from './types.js';

/**
 * Gemini Live API with the dedicated transcription model. The session is a
 * speech-to-text pipeline (TEXT modality, no model reply): the server sends
 * `interimInputTranscription` hypotheses while someone is speaking and one
 * `inputTranscription` per finalized segment.
 *
 * Docs: https://ai.google.dev/gemini-api/docs/live-api/live-transcribe
 */

const ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';
const MODEL = 'models/gemini-3.5-transcribe-live';

interface Transcription {
  text?: string;
  languageCode?: string;
  startOffset?: string;
  endOffset?: string;
}

interface GeminiServerMessage {
  setupComplete?: object;
  serverContent?: {
    interimInputTranscription?: Transcription;
    inputTranscription?: Transcription;
  };
  goAway?: { timeLeft?: string };
  error?: { message?: string };
}

/** "12.5s" (protobuf Duration JSON) → seconds. */
const parseOffset = (value: string | undefined): number | null => {
  if (!value) return null;
  const seconds = Number.parseFloat(value);
  return Number.isFinite(seconds) ? seconds : null;
};

const decodeFrame = async (data: unknown): Promise<string> => {
  if (typeof data === 'string') return data;
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  return '';
};

const connectGemini = (apiKey: string, language: string, callbacks: AsrStreamCallbacks): AsrStream => {
  const socket = new WebSocket(`${ENDPOINT}?key=${encodeURIComponent(apiKey)}`);
  let closed = false;
  let failed = false;
  let ready = false;

  socket.addEventListener('open', () => {
    callbacks.onOpen();
    socket.send(
      JSON.stringify({
        setup: {
          model: MODEL,
          generationConfig: { responseModalities: ['TEXT'] },
          // Empty list = automatic language detection.
          inputAudioTranscription: { languageCodes: language && language !== 'auto' ? [language] : [] },
        },
      }),
    );
  });

  const handle = (raw: string): void => {
    let message: GeminiServerMessage;
    try {
      message = JSON.parse(raw) as GeminiServerMessage;
    } catch {
      return;
    }
    if (message.setupComplete) {
      ready = true;
      callbacks.onReady();
      return;
    }
    if (message.error?.message) {
      failed = true;
      callbacks.onError(message.error.message, false);
      return;
    }
    if (message.goAway) {
      // The server is about to end this session (sessions are time-limited);
      // a fresh one continues the transcript.
      failed = true;
      callbacks.onError('Gemini session ended', true);
      return;
    }
    const interim = message.serverContent?.interimInputTranscription?.text;
    if (typeof interim === 'string') callbacks.onPartial(interim);

    const final = message.serverContent?.inputTranscription;
    if (final && typeof final.text === 'string' && final.text.trim()) {
      const start = parseOffset(final.startOffset);
      const end = parseOffset(final.endOffset);
      callbacks.onCommitted({
        text: final.text,
        // No word timings over Live; one span covering the segment is enough
        // to place the cue on a video timeline.
        words: start !== null && end !== null ? [{ text: final.text, start, end }] : [],
        languageCode: final.languageCode,
      });
    }
  };

  socket.addEventListener('message', event => {
    void decodeFrame(event.data).then(text => {
      if (text && !closed) handle(text);
    });
  });
  socket.addEventListener('error', () => {
    if (closed) return;
    failed = true;
    callbacks.onError('Gemini connection failed', false);
  });
  socket.addEventListener('close', event => {
    if (closed || failed) return;
    // A close before setup completes is a rejected key / model, not a blip.
    if (!ready) callbacks.onError(event.reason || 'Gemini rejected the session (check the API key)', false);
    else callbacks.onClose();
  });

  return {
    get ready() {
      return ready && socket.readyState === WebSocket.OPEN;
    },
    sendAudio: pcm => {
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({
          realtimeInput: { audio: { data: bytesToBase64(pcm), mimeType: 'audio/pcm;rate=16000' } },
        }),
      );
    },
    close: () => {
      closed = true;
      socket.close();
    },
  };
};

export { connectGemini, parseOffset };
