import { decodeFrame, encodeFrame, UtteranceTracker } from './doubao.js';
import { describe, expect, it } from 'vitest';

const serverFrame = (flags: number, json: unknown, sequence?: number): ArrayBuffer => {
  const payload = new TextEncoder().encode(JSON.stringify(json));
  const hasSeq = sequence !== undefined;
  const bytes = new Uint8Array(4 + (hasSeq ? 4 : 0) + 4 + payload.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x11;
  bytes[1] = (0x9 << 4) | flags;
  bytes[2] = 0x10;
  let offset = 4;
  if (hasSeq) {
    view.setInt32(offset, sequence);
    offset += 4;
  }
  view.setUint32(offset, payload.length);
  bytes.set(payload, offset + 4);
  return bytes.buffer;
};

describe('doubao framing', () => {
  it('encodes header, big-endian size and payload', () => {
    const frame = new Uint8Array(encodeFrame(0x2, 0x2, 0, new Uint8Array([1, 2, 3]), 0x1));
    expect([...frame]).toEqual([0x11, 0x22, 0x01, 0x00, 0, 0, 0, 3, 1, 2, 3]);
  });

  it('decodes server responses with and without a sequence field', () => {
    const body = { result: { text: 'hi' } };
    for (const frame of [serverFrame(0x1, body, 7), serverFrame(0x0, body), serverFrame(0x3, body, -3)]) {
      const decoded = decodeFrame(frame);
      expect(decoded.kind).toBe('response');
      if (decoded.kind === 'response') {
        expect(JSON.parse(new TextDecoder().decode(decoded.payload))).toEqual(body);
        expect(decoded.gzip).toBe(false);
      }
    }
    const last = decodeFrame(serverFrame(0x3, body, -3));
    expect(last.kind === 'response' && last.last).toBe(true);
  });

  it('decodes error frames', () => {
    const message = new TextEncoder().encode('bad audio');
    const bytes = new Uint8Array(12 + message.length);
    const view = new DataView(bytes.buffer);
    bytes[0] = 0x11;
    bytes[1] = 0xf0;
    view.setUint32(4, 45000151);
    view.setUint32(8, message.length);
    bytes.set(message, 12);
    expect(decodeFrame(bytes.buffer)).toEqual({ kind: 'error', code: 45000151, message: 'bad audio' });
  });
});

describe('UtteranceTracker', () => {
  it('reports growing text as partial and commits each definite sentence once', () => {
    const tracker = new UtteranceTracker();
    expect(tracker.update([{ text: '你好', start_time: 0, end_time: 400 }])).toEqual({ commits: [], partial: '你好' });
    const done = tracker.update([
      {
        text: '你好，世界。',
        start_time: 0,
        end_time: 900,
        definite: true,
        words: [{ text: '你好', start_time: 0, end_time: 400 }],
      },
    ]);
    expect(done.commits).toEqual([{ text: '你好，世界。', words: [{ text: '你好', start: 0, end: 0.4 }] }]);
    expect(done.partial).toBe('');
    // The same definite sentence repeated in a later response is not re-committed.
    expect(tracker.update([{ text: '你好，世界。', start_time: 0, definite: true }]).commits).toEqual([]);
  });

  it('commits a sentence that drops out of the list without a definite flag', () => {
    const tracker = new UtteranceTracker();
    tracker.update([{ text: 'first sentence', start_time: 0, end_time: 800 }]);
    const next = tracker.update([{ text: 'second', start_time: 1200, end_time: 1500 }]);
    expect(next.commits.map(c => c.text)).toEqual(['first sentence']);
    expect(next.partial).toBe('second');
  });
});
