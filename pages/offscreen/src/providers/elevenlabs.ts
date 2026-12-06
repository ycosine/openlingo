import { bytesToBase64 } from './types.js';
import type { AsrStream, AsrStreamCallbacks } from './types.js';
import type { AsrWord } from '@extension/shared';

interface ElevenLabsMessage {
  message_type?: string;
  text?: string;
  language_code?: string;
  words?: AsrWord[];
  error?: string;
  message?: string;
}

const ERROR_TYPES = new Set([
  'auth_error',
  'quota_exceeded',
  'transcriber_error',
  'input_error',
  'error',
  'commit_throttled',
  'unaccepted_terms',
  'rate_limited',
  'queue_overflow',
  'resource_exhausted',
  'session_time_limit_exceeded',
  'chunk_size_exceeded',
  'insufficient_audio_activity',
]);

const socketUrl = (token: string, language: string): string => {
  const url = new URL('wss://api.elevenlabs.io/v1/speech-to-text/realtime');
  url.searchParams.set('model_id', 'scribe_v2_realtime');
  url.searchParams.set('token', token);
  url.searchParams.set('audio_format', 'pcm_16000');
  url.searchParams.set('include_timestamps', 'true');
  url.searchParams.set('include_language_detection', 'true');
  url.searchParams.set('commit_strategy', 'vad');
  url.searchParams.set('vad_silence_threshold_secs', '0.8');
  if (language && language !== 'auto') url.searchParams.set('language_code', language);
  return url.toString();
};

/** ElevenLabs Scribe v2 realtime, authenticated with a single-use token. */
const connectElevenLabs = (token: string, language: string, callbacks: AsrStreamCallbacks): AsrStream => {
  const socket = new WebSocket(socketUrl(token, language));
  let closed = false;
  let failed = false;

  socket.addEventListener('open', () => callbacks.onOpen());
  socket.addEventListener('message', event => {
    if (typeof event.data !== 'string') return;
    let message: ElevenLabsMessage;
    try {
      message = JSON.parse(event.data) as ElevenLabsMessage;
    } catch {
      return;
    }
    if (message.message_type === 'session_started') {
      callbacks.onReady();
    } else if (message.message_type === 'partial_transcript') {
      callbacks.onPartial(message.text ?? '');
    } else if (message.message_type === 'committed_transcript_with_timestamps') {
      callbacks.onCommitted({
        text: message.text ?? '',
        words: message.words ?? [],
        languageCode: message.language_code,
      });
    } else if (message.message_type && ERROR_TYPES.has(message.message_type)) {
      failed = true;
      // Hitting the per-session time limit only ends this stream; a fresh
      // token + socket can pick up where it left off.
      callbacks.onError(
        message.error ?? message.message ?? message.message_type,
        message.message_type === 'session_time_limit_exceeded',
      );
    }
  });
  socket.addEventListener('error', () => {
    if (closed) return;
    failed = true;
    callbacks.onError('ElevenLabs connection failed', false);
  });
  socket.addEventListener('close', () => {
    if (!closed && !failed) callbacks.onClose();
  });

  return {
    get ready() {
      return socket.readyState === WebSocket.OPEN;
    },
    sendAudio: pcm => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({
          message_type: 'input_audio_chunk',
          audio_base_64: bytesToBase64(pcm),
          sample_rate: 16_000,
        }),
      );
    },
    close: () => {
      closed = true;
      socket.close();
    },
  };
};

export { connectElevenLabs };
