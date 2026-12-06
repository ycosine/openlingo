/**
 * Multi-paragraph batching for chat-style (LLM) providers.
 *
 * One request per paragraph makes a page translate at "3 paragraphs per
 * round-trip". The default system prompt already defines a `%%` paragraph
 * separator protocol, so several texts can share one request: join with the
 * separator, split the answer on it. When the model returns a different number
 * of segments the batch is redone one text at a time, so correctness never
 * depends on the model following the protocol.
 */

const SEPARATOR = '%%';
const JOINER = `\n\n${SEPARATOR}\n\n`;
/** A separator on its own line (models vary the surrounding blank lines). */
const SPLIT_RE = /\s*(?:^|\n)[ \t]*%%[ \t]*(?:\n|$)\s*/;

type CallOne = (text: string, onDelta?: (accumulated: string) => void) => Promise<string>;

interface BatchOptions {
  /** The system prompt in use — batching needs it to describe the `%%` protocol. */
  systemPrompt: string;
  onPartial?: (index: number, text: string) => void;
}

const joinForBatch = (texts: string[]): string => texts.join(JOINER);

/** Split a (possibly still streaming) batched answer into per-text segments. */
const splitBatchOutput = (output: string): string[] =>
  output
    .trim()
    .split(SPLIT_RE)
    .map(part => part.trim());

/** Whether these texts can safely share one request. */
const canBatch = (texts: string[], systemPrompt: string): boolean =>
  texts.length > 1 && systemPrompt.includes(SEPARATOR) && texts.every(text => !text.includes(SEPARATOR));

const translateIndividually = async (texts: string[], callOne: CallOne, options: BatchOptions): Promise<string[]> => {
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += 1) {
    const onPartial = options.onPartial;
    out.push(await callOne(texts[i], onPartial ? text => onPartial(i, text) : undefined));
  }
  return out;
};

/**
 * Translate `texts` with as few requests as possible. Result order and length
 * always match the input.
 */
const translateBatched = async (texts: string[], callOne: CallOne, options: BatchOptions): Promise<string[]> => {
  if (texts.length === 0) return [];
  if (!canBatch(texts, options.systemPrompt)) return translateIndividually(texts, callOne, options);

  const onPartial = options.onPartial;
  let completed = 0;
  const combined = await callOne(
    joinForBatch(texts),
    onPartial
      ? accumulated => {
          const parts = splitBatchOutput(accumulated);
          const last = Math.min(parts.length, texts.length) - 1;
          // Segments before the last one are complete: report each once.
          for (; completed < last; completed += 1) {
            if (parts[completed]) onPartial(completed, parts[completed]);
          }
          // Only the last segment is still growing.
          if (last >= 0 && parts[last]) onPartial(last, parts[last]);
        }
      : undefined,
  );
  const parts = splitBatchOutput(combined);
  if (parts.length === texts.length && parts.every(part => part.length > 0)) return parts;

  // The model merged, dropped or added paragraphs — fall back to exact 1:1.
  return translateIndividually(texts, callOne, options);
};

export { canBatch, joinForBatch, splitBatchOutput, translateBatched };
export type { BatchOptions, CallOne };
