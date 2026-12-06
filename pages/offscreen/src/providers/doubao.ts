import type { AsrCommit, AsrStream, AsrStreamCallbacks } from './types.js';

/**
 * Volcengine 豆包 large-model streaming ASR (双向流式优化版).
 *
 * Auth is by handshake headers, which a browser WebSocket cannot set — the
 * background installs a declarativeNetRequest rule that adds them to this
 * endpoint's upgrade request.
 *
 * Wire format: every message is a 4-byte header, [sequence], a 4-byte
 * big-endian payload size and the payload.
 *   byte 0: protocol version (0x1) | header size in 4-byte units (0x1)
 *   byte 1: message type | flags
 *   byte 2: serialization (0 none, 1 JSON) | compression (0 none, 1 gzip)
 *   byte 3: reserved
 *
 * Docs: https://docs.volcengine.com/docs/6561/1354869
 */

const ENDPOINT = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async';

const MSG_FULL_CLIENT = 0x1;
const MSG_AUDIO_ONLY = 0x2;
const MSG_FULL_SERVER = 0x9;
const MSG_ERROR = 0xf;
const FLAG_HAS_SEQUENCE = 0x1;
const FLAG_LAST = 0x2;
const SERIALIZATION_JSON = 0x1;
const COMPRESSION_GZIP = 0x1;

/** Server gave up waiting for audio — the stream is gone but a new one works. */
const ERROR_PACKET_TIMEOUT = 45000081;

interface DoubaoWord {
  text?: string;
  start_time?: number;
  end_time?: number;
}

interface DoubaoUtterance {
  text?: string;
  start_time?: number;
  end_time?: number;
  definite?: boolean;
  words?: DoubaoWord[];
}

interface DoubaoResponse {
  result?: { text?: string; utterances?: DoubaoUtterance[] };
}

type DoubaoFrame =
  | { kind: 'response'; payload: Uint8Array; gzip: boolean; last: boolean }
  | { kind: 'error'; code: number; message: string }
  | { kind: 'unknown' };

const encodeFrame = (
  messageType: number,
  flags: number,
  serialization: number,
  payload: Uint8Array,
  compression = 0,
): ArrayBuffer => {
  const frame = new Uint8Array(8 + payload.length);
  frame[0] = 0x11;
  frame[1] = (messageType << 4) | flags;
  frame[2] = (serialization << 4) | compression;
  frame[3] = 0x00;
  new DataView(frame.buffer).setUint32(4, payload.length);
  frame.set(payload, 8);
  return frame.buffer;
};

const decodeFrame = (buffer: ArrayBuffer): DoubaoFrame => {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 8) return { kind: 'unknown' };
  const view = new DataView(buffer);
  const headerSize = (bytes[0] & 0x0f) * 4;
  const messageType = bytes[1] >> 4;
  const flags = bytes[1] & 0x0f;
  const gzipped = (bytes[2] & 0x0f) === COMPRESSION_GZIP;
  let offset = headerSize;

  if (messageType === MSG_ERROR) {
    if (bytes.length < offset + 8) return { kind: 'unknown' };
    const code = view.getUint32(offset);
    const size = view.getUint32(offset + 4);
    const message = new TextDecoder().decode(bytes.subarray(offset + 8, offset + 8 + size));
    return { kind: 'error', code, message };
  }
  if (messageType !== MSG_FULL_SERVER) return { kind: 'unknown' };

  if (flags & FLAG_HAS_SEQUENCE) offset += 4;
  if (bytes.length < offset + 4) return { kind: 'unknown' };
  const size = view.getUint32(offset);
  offset += 4;
  return {
    kind: 'response',
    payload: bytes.subarray(offset, offset + size),
    gzip: gzipped,
    last: (flags & FLAG_LAST) !== 0,
  };
};

const gunzip = async (data: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const gzip = async (data: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const toCommit = (utterance: DoubaoUtterance): AsrCommit => ({
  text: utterance.text ?? '',
  words: (utterance.words ?? [])
    .filter(word => typeof word.start_time === 'number' && typeof word.end_time === 'number' && word.start_time >= 0)
    .map(word => ({ text: word.text ?? '', start: word.start_time! / 1000, end: word.end_time! / 1000 })),
});

/**
 * Turns the server's rolling utterance list into partial / committed events.
 *
 * With `result_type: "single"` each response lists the sentences still being
 * worked on. A sentence is final when it is flagged `definite`, or — as a
 * fallback, since that flag depends on the second recognition pass — when it
 * drops out of the list because a later sentence superseded it.
 */
class UtteranceTracker {
  /** start_time → last text of sentences seen but not yet committed. */
  private open = new Map<number, DoubaoUtterance>();
  private committed = new Set<number>();

  update(utterances: DoubaoUtterance[]): { commits: AsrCommit[]; partial: string } {
    const commits: AsrCommit[] = [];
    const seen = new Set<number>();
    const pending: string[] = [];

    for (const utterance of utterances) {
      const text = (utterance.text ?? '').trim();
      const key = utterance.start_time ?? -1;
      seen.add(key);
      if (!text || this.committed.has(key)) continue;
      if (utterance.definite) {
        this.committed.add(key);
        this.open.delete(key);
        commits.push(toCommit(utterance));
      } else {
        this.open.set(key, utterance);
        pending.push(text);
      }
    }

    for (const [key, utterance] of this.open) {
      if (seen.has(key)) continue;
      this.open.delete(key);
      this.committed.add(key);
      commits.push(toCommit(utterance));
    }
    commits.sort((a, b) => (a.words[0]?.start ?? 0) - (b.words[0]?.start ?? 0));
    return { commits, partial: pending.join(' ') };
  }
}

const connectDoubao = (callbacks: AsrStreamCallbacks): AsrStream => {
  const socket = new WebSocket(ENDPOINT);
  socket.binaryType = 'arraybuffer';
  const tracker = new UtteranceTracker();
  let closed = false;
  let failed = false;
  let ready = false;

  // Payloads are gzipped like the vendor's reference clients; compression is
  // async, so outgoing frames go through one chain to stay in order.
  let outgoing: Promise<void> = Promise.resolve();
  const send = (messageType: number, flags: number, serialization: number, payload: Uint8Array): void => {
    outgoing = outgoing
      .then(async () => {
        const body = await gzip(payload);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(encodeFrame(messageType, flags, serialization, body, COMPRESSION_GZIP));
        }
      })
      .catch(() => undefined);
  };

  socket.addEventListener('open', () => {
    callbacks.onOpen();
    const request = {
      user: { uid: 'openlingo' },
      audio: { format: 'pcm', codec: 'raw', rate: 16_000, bits: 16, channel: 1 },
      request: {
        model_name: 'bigmodel',
        enable_itn: true,
        enable_punc: true,
        show_utterances: true,
        result_type: 'single',
        end_window_size: 800,
        force_to_speech_time: 1000,
        // Second pass re-recognizes each finished sentence and marks it definite.
        enable_nonstream: true,
      },
    };
    send(MSG_FULL_CLIENT, 0, SERIALIZATION_JSON, new TextEncoder().encode(JSON.stringify(request)));
    // The server does not acknowledge the request separately.
    ready = true;
    callbacks.onReady();
  });

  const handleResponse = (payload: Uint8Array): void => {
    let response: DoubaoResponse;
    try {
      response = JSON.parse(new TextDecoder().decode(payload)) as DoubaoResponse;
    } catch {
      return;
    }
    const utterances = response.result?.utterances;
    if (!utterances) {
      const text = response.result?.text;
      if (typeof text === 'string') callbacks.onPartial(text);
      return;
    }
    const { commits, partial } = tracker.update(utterances);
    for (const commit of commits) callbacks.onCommitted(commit);
    callbacks.onPartial(partial);
  };

  // Frames are decoded asynchronously (gzip); keep them in arrival order.
  let chain: Promise<void> = Promise.resolve();
  socket.addEventListener('message', event => {
    if (!(event.data instanceof ArrayBuffer)) return;
    const frame = decodeFrame(event.data);
    if (frame.kind === 'error') {
      failed = true;
      callbacks.onError(`Doubao ${frame.code}: ${frame.message}`, frame.code === ERROR_PACKET_TIMEOUT);
      return;
    }
    if (frame.kind !== 'response') return;
    chain = chain
      .then(async () => {
        const payload = frame.gzip ? await gunzip(frame.payload) : frame.payload;
        if (!closed) handleResponse(payload);
      })
      .catch(() => undefined);
  });
  socket.addEventListener('error', () => {
    if (closed) return;
    failed = true;
    callbacks.onError('Doubao connection failed — check the API key and resource id', false);
  });
  socket.addEventListener('close', () => {
    if (!closed && !failed) callbacks.onClose();
  });

  return {
    get ready() {
      return ready && socket.readyState === WebSocket.OPEN;
    },
    sendAudio: pcm => {
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      send(MSG_AUDIO_ONLY, 0, 0, new Uint8Array(pcm));
    },
    close: () => {
      closed = true;
      // Let queued audio drain before closing.
      void outgoing.finally(() => socket.close());
    },
  };
};

export { connectDoubao, decodeFrame, encodeFrame, UtteranceTracker };
