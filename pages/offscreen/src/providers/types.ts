import type { AsrWord } from '@extension/shared';

/** A finalized utterance from a provider. */
interface AsrCommit {
  text: string;
  /** Word timings in seconds from the start of this stream; may be empty. */
  words: AsrWord[];
  languageCode?: string;
}

interface AsrStreamCallbacks {
  /** Transport is up; the provider handshake may still be in progress. */
  onOpen: () => void;
  /** The provider accepts audio from now on. Marks the stream's time origin. */
  onReady: () => void;
  /** Latest hypothesis for the utterance in progress (replaces the previous one). */
  onPartial: (text: string) => void;
  onCommitted: (commit: AsrCommit) => void;
  /** `recoverable`: the stream ended but a fresh one can pick up. */
  onError: (message: string, recoverable: boolean) => void;
  /** The connection closed without a reported error. */
  onClose: () => void;
}

/** One realtime recognition stream. Created per (re)connect. */
interface AsrStream {
  /** Whether `sendAudio` would currently reach the provider. */
  readonly ready: boolean;
  /** 16 kHz mono PCM16LE. */
  sendAudio: (pcm: ArrayBuffer) => void;
  close: () => void;
}

const bytesToBase64 = (buffer: ArrayBuffer): string => {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const BLOCK = 0x8000;
  for (let i = 0; i < bytes.length; i += BLOCK) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + BLOCK)));
  }
  return btoa(binary);
};

export { bytesToBase64 };
export type { AsrCommit, AsrStream, AsrStreamCallbacks };
