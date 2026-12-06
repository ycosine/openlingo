import { buildTranscriptText, isEcho, partialSlice } from './transcript.js';
import { describe, expect, it } from 'vitest';

const segments = [
  { id: 0, text: 'Hello everyone.', at: new Date(2026, 0, 1, 9, 5, 7).getTime() },
  { id: 1, text: '大家好', at: new Date(2026, 0, 1, 9, 5, 12).getTime() },
];
const translations: Record<number, string> = { 0: '大家好。', 1: '大家好' };
const translationOf = (s: { id: number }) => translations[s.id] ?? '';

describe('buildTranscriptText', () => {
  it('exports bilingual lines and drops translations that only echo the source', () => {
    expect(buildTranscriptText(segments, translationOf, 'both')).toBe(
      '[09:05:07]\nHello everyone.\n大家好。\n\n[09:05:12]\n大家好',
    );
  });

  it('respects the view mode, falling back to the source when untranslated', () => {
    expect(buildTranscriptText(segments, translationOf, 'original')).toBe(
      '[09:05:07]\nHello everyone.\n\n[09:05:12]\n大家好',
    );
    expect(buildTranscriptText(segments, () => '', 'translation')).toContain('Hello everyone.');
    expect(buildTranscriptText(segments.slice(0, 1), translationOf, 'translation')).toBe('[09:05:07]\n大家好。');
  });
});

describe('speaker labels', () => {
  it('marks microphone lines as Me in the export', () => {
    const mine = [
      { id: 2, text: '我同意这个方案', at: new Date(2026, 0, 1, 9, 6, 0).getTime(), speaker: 'me' as const },
    ];
    expect(buildTranscriptText(mine, () => 'I agree with this plan', 'both')).toBe(
      '[09:06:00] Me\n我同意这个方案\nI agree with this plan',
    );
  });
});

describe('helpers', () => {
  it('isEcho ignores case and spacing', () => {
    expect(isEcho('Hello  World', 'hello world')).toBe(true);
    expect(isEcho('Hello', '你好')).toBe(false);
  });

  it('partialSlice keeps a bounded tail starting on a word', () => {
    expect(partialSlice('short text', 50)).toBe('short text');
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
    const slice = partialSlice(long, 60);
    expect(slice.length).toBeLessThanOrEqual(60);
    expect(slice.startsWith('word')).toBe(true);
    expect(long.endsWith(slice)).toBe(true);
  });
});
