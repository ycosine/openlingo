import { canBatch, splitBatchOutput, translateBatched } from './batch.js';
import { describe, expect, it, vi } from 'vitest';

const PROMPT = 'Translate. Use %% as paragraph separator.';

describe('splitBatchOutput', () => {
  it('splits on a separator line regardless of surrounding blank lines', () => {
    expect(splitBatchOutput('甲\n\n%%\n\n乙\n%%\n丙')).toEqual(['甲', '乙', '丙']);
    expect(splitBatchOutput('  单段译文  ')).toEqual(['单段译文']);
  });

  it('does not split on %% inside a line', () => {
    expect(splitBatchOutput('增长 50%% 左右')).toEqual(['增长 50%% 左右']);
  });
});

describe('canBatch', () => {
  it('needs several texts, a prompt that defines %%, and no %% in the texts', () => {
    expect(canBatch(['a', 'b'], PROMPT)).toBe(true);
    expect(canBatch(['a'], PROMPT)).toBe(false);
    expect(canBatch(['a', 'b'], 'Custom prompt without the protocol')).toBe(false);
    expect(canBatch(['a %% b', 'c'], PROMPT)).toBe(false);
  });
});

describe('translateBatched', () => {
  it('sends several texts in one request and maps results back in order', async () => {
    const callOne = vi.fn(async (text: string) =>
      text
        .split('\n\n%%\n\n')
        .map(part => `译:${part}`)
        .join('\n\n%%\n\n'),
    );
    const out = await translateBatched(['one', 'two', 'three'], callOne, { systemPrompt: PROMPT });
    expect(out).toEqual(['译:one', '译:two', '译:three']);
    expect(callOne).toHaveBeenCalledTimes(1);
  });

  it('falls back to one request per text when the model returns the wrong number of parts', async () => {
    const callOne = vi.fn(async (text: string) => (text.includes('%%') ? '合并成了一段' : `译:${text}`));
    const out = await translateBatched(['one', 'two'], callOne, { systemPrompt: PROMPT });
    expect(out).toEqual(['译:one', '译:two']);
    expect(callOne).toHaveBeenCalledTimes(3);
  });

  it('routes streamed partials to the segment being written', async () => {
    const partials: Array<[number, string]> = [];
    const callOne = async (_text: string, onDelta?: (accumulated: string) => void) => {
      onDelta?.('第一');
      onDelta?.('第一段\n\n%%\n\n第');
      onDelta?.('第一段\n\n%%\n\n第二段');
      return '第一段\n\n%%\n\n第二段';
    };
    const out = await translateBatched(['a', 'b'], callOne, {
      systemPrompt: PROMPT,
      onPartial: (index, text) => partials.push([index, text]),
    });
    expect(out).toEqual(['第一段', '第二段']);
    expect(partials[0]).toEqual([0, '第一']);
    expect(partials.at(-1)).toEqual([1, '第二段']);
    expect(partials).toContainEqual([0, '第一段']);
  });

  it('keeps single texts and custom prompts on the one-by-one path', async () => {
    const callOne = vi.fn(async (text: string) => `译:${text}`);
    expect(await translateBatched(['a', 'b'], callOne, { systemPrompt: 'no protocol' })).toEqual(['译:a', '译:b']);
    expect(callOne).toHaveBeenCalledTimes(2);
  });
});

describe('google batch response', () => {
  it('accepts both response shapes and rejects misaligned answers', async () => {
    const { parseBatchResponse } = await import('./google-free.js');
    expect(
      parseBatchResponse(
        [
          ['你好', 'en'],
          ['世界', 'en'],
        ],
        2,
      ),
    ).toEqual(['你好', '世界']);
    expect(parseBatchResponse(['你好', '世界'], 2)).toEqual(['你好', '世界']);
    expect(parseBatchResponse(['你好'], 2)).toBeNull();
    expect(parseBatchResponse([['你好', 'en'], 5], 2)).toBeNull();
  });
});
