import { TranslationError } from '../types.js';
import type { TranslateRequest, TranslationProvider, ValidateResult } from '../types.js';

const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

const mapLang = (lang: string | undefined): string => {
  if (!lang) return 'auto';
  const lc = lang.toLowerCase();
  if (lc === 'auto') return 'auto';
  // DeepL-style codes ("ZH", "EN-US") → Google two-letter
  if (lc.startsWith('zh')) return 'zh-CN';
  return lc.split('-')[0];
};

const translateOne = async (
  text: string,
  sourceLang: string,
  targetLang: string,
  signal?: AbortSignal,
): Promise<string> => {
  const url = new URL(ENDPOINT);
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', mapLang(sourceLang));
  url.searchParams.set('tl', mapLang(targetLang));
  url.searchParams.set('dt', 't');
  url.searchParams.set('q', text);

  let res: Response;
  try {
    res = await fetch(url.toString(), { method: 'GET', signal });
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new TranslationError('ABORTED', 'Request aborted');
    }
    throw new TranslationError('NETWORK', (err as Error).message);
  }

  if (!res.ok) {
    const code = res.status === 429 ? 'RATE_LIMIT' : 'HTTP_ERROR';
    throw new TranslationError(code, `Google ${res.status}: ${res.statusText}`, res.status);
  }

  const data = (await res.json()) as unknown;
  // Shape: [[[translated, source, ...], ...], ...]
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new TranslationError('PARSE', 'Unexpected Google response shape');
  }
  let out = '';
  for (const seg of data[0] as unknown[]) {
    if (Array.isArray(seg) && typeof seg[0] === 'string') out += seg[0];
  }
  return out;
};

const BATCH_ENDPOINT = 'https://translate.googleapis.com/translate_a/t';

/** Parse the multi-text endpoint's answer: one entry per text, either a bare
 *  string (fixed source language) or `[translation, detectedLang]` (auto). */
const parseBatchResponse = (data: unknown, expected: number): string[] | null => {
  if (!Array.isArray(data) || data.length !== expected) return null;
  const out: string[] = [];
  for (const entry of data) {
    const text = Array.isArray(entry) ? entry[0] : entry;
    if (typeof text !== 'string') return null;
    out.push(text);
  }
  return out;
};

/**
 * Translate several texts in one request. The free endpoint rate-limits by
 * request count, so one request per paragraph gets a page throttled (HTTP 429)
 * almost immediately; a batch costs a single request.
 * Returns null when the answer doesn't line up 1:1 with the input.
 */
const translateMany = async (
  texts: string[],
  sourceLang: string,
  targetLang: string,
  signal?: AbortSignal,
): Promise<string[] | null> => {
  const url = new URL(BATCH_ENDPOINT);
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', mapLang(sourceLang));
  url.searchParams.set('tl', mapLang(targetLang));
  const body = new URLSearchParams();
  for (const text of texts) body.append('q', text);

  let res: Response;
  try {
    res = await fetch(url.toString(), { method: 'POST', body, signal });
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new TranslationError('ABORTED', 'Request aborted');
    }
    throw new TranslationError('NETWORK', (err as Error).message);
  }
  if (res.status === 429) throw new TranslationError('RATE_LIMIT', `Google ${res.status}: ${res.statusText}`, 429);
  if (!res.ok) return null;
  try {
    return parseBatchResponse(await res.json(), texts.length);
  } catch {
    return null;
  }
};

export const createGoogleFreeProvider = (): TranslationProvider => ({
  id: 'google-free',
  maxTextsPerRequest: 12,
  softMaxCharsPerRequest: 4_500,
  // The endpoint throttles bursts; few, larger requests stay under its limit.
  maxConcurrency: 2,
  preservesHtml: false,
  credentialFields: [],

  async translate(req: TranslateRequest): Promise<string[]> {
    if (req.texts.length === 0) return [];
    const source = req.sourceLang ?? 'auto';
    const batched = await translateMany(req.texts, source, req.targetLang, req.signal);
    if (batched) return batched;
    // Unexpected answer shape: fall back to the single-text endpoint.
    const out: string[] = [];
    for (const t of req.texts) {
      out.push(await translateOne(t, source, req.targetLang, req.signal));
    }
    return out;
  },

  async validate(): Promise<ValidateResult> {
    return { ok: true };
  },
});

export { parseBatchResponse };
