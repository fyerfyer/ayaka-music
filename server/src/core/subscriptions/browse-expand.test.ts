import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import type { LlmChat } from '../llm/gateway.js';
import { BrowseExpandCache, expandBrowseQueries } from './browse-expand.js';

function fakeLlm(
  behavior: 'ok' | 'throw' | 'slow',
  payload: unknown = { queries: [] },
  options: { calls: number; timeoutMs?: number[] } = { calls: 0 },
): LlmChat {
  return {
    config: () => ({ baseUrl: 'http://fake', apiKey: 'fake', model: 'fake-model' }),
    chat: async () => '',
    complete: async (
      schema: z.ZodType,
      _messages: unknown,
      completeOptions?: { timeoutMs?: number },
    ) => {
      options.calls += 1;
      if (completeOptions?.timeoutMs !== undefined) {
        options.timeoutMs?.push(completeOptions.timeoutMs);
      }
      if (behavior === 'throw') throw new Error('upstream down');
      if (behavior === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      return schema.parse(payload);
    },
  } as unknown as LlmChat;
}

test('expandBrowseQueries：过滤原查询/重复项，最多 3 个并缓存成功结果', async () => {
  const state = { calls: 0, timeoutMs: [] as number[] };
  const llm = fakeLlm(
    'ok',
    { queries: ['Alpha', 'アルファ', 'Alpha 合集', 'アルファ 合集', 'Alpha 歌单', 'Alpha 精选'] },
    state,
  );
  const cache = new BrowseExpandCache(60_000, () => Date.now(), 10);
  const first = await expandBrowseQueries({ llm, timeoutMs: 2_000, cache }, 'Alpha');
  assert.deepEqual(first, ['アルファ', 'Alpha 合集', 'アルファ 合集']);
  assert.deepEqual(state.timeoutMs, [2_000]);

  const second = await expandBrowseQueries({ llm, timeoutMs: 2_000, cache }, 'Alpha');
  assert.deepEqual(second, first);
  assert.equal(state.calls, 1);
});

test('expandBrowseQueries：失败/超时返回空数组且不写缓存', async () => {
  const failing = { calls: 0 };
  const failed = await expandBrowseQueries(
    { llm: fakeLlm('throw', undefined, failing), timeoutMs: 50 },
    'Alpha',
  );
  assert.deepEqual(failed, []);
  assert.equal(failing.calls, 1);

  const hanging = { calls: 0 };
  const startedAt = Date.now();
  const timedOut = await expandBrowseQueries(
    { llm: fakeLlm('slow', { queries: [] }, hanging), timeoutMs: 20 },
    'Alpha',
  );
  assert.deepEqual(timedOut, []);
  assert.equal(hanging.calls, 1);
  assert.ok(Date.now() - startedAt < 1_000);
});

test('BrowseExpandCache：过期后重新生成', async () => {
  let now = 1_000;
  const state = { calls: 0 };
  const cache = new BrowseExpandCache(100, () => now, 10);
  const llm = fakeLlm('ok', { queries: ['アルファ'] }, state);

  await expandBrowseQueries({ llm, timeoutMs: 100, cache }, 'Alpha');
  await expandBrowseQueries({ llm, timeoutMs: 100, cache }, 'Alpha');
  assert.equal(state.calls, 1);

  now += 101;
  await expandBrowseQueries({ llm, timeoutMs: 100, cache }, 'Alpha');
  assert.equal(state.calls, 2);
});
