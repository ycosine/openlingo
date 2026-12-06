import type { AsrTranscriptSegment } from '@extension/shared';

type ViewMode = 'both' | 'translation' | 'original';

const formatClock = (epochMs: number): string => {
  const d = new Date(epochMs);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** Hide a "translation" that just echoes the source (already in the target language). */
const isEcho = (source: string, translation: string): boolean =>
  source.replace(/\s+/g, ' ').trim().toLowerCase() === translation.replace(/\s+/g, ' ').trim().toLowerCase();

/** Plain-text export of the transcript in the current view mode. */
const buildTranscriptText = (
  segments: AsrTranscriptSegment[],
  translationOf: (segment: AsrTranscriptSegment) => string,
  mode: ViewMode,
): string =>
  segments
    .map(segment => {
      const translation = translationOf(segment);
      const lines = [`[${formatClock(segment.at)}]${segment.speaker === 'me' ? ' Me' : ''}`];
      if (mode !== 'translation' || !translation) lines.push(segment.text);
      if (mode !== 'original' && translation && !isEcho(segment.text, translation)) lines.push(translation);
      return lines.join('\n');
    })
    .join('\n\n');

/**
 * Tail of a growing partial to send for a provisional translation: bounded so
 * a long monologue doesn't resend minutes of text, and cut on a word boundary.
 */
const partialSlice = (partial: string, maxChars: number): string => {
  const text = partial.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  const tail = text.slice(text.length - maxChars);
  const space = tail.indexOf(' ');
  return space > -1 && space < 24 ? tail.slice(space + 1) : tail;
};

export { buildTranscriptText, formatClock, isEcho, partialSlice };
export type { ViewMode };
