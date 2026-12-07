import { test } from 'node:test';
import { z } from 'zod';
import assert from 'node:assert/strict';
import type { LlmChat } from '../../llm/gateway.js';
import { DiscoveryPlanCache, planDiscovery } from './llm-plan.js';

function fakeLlm(payload: unknown, calls: { count: number }): LlmChat {
  return {
    config: () => ({ baseUrl: 'http://fake', apiKey: 'fake', model: 'fake-model' }),
    chat: async () => '',
    complete: async (schema: z.ZodType) => {
      calls.count += 1;
      return schema.parse(payload);
    },
  } as unknown as LlmChat;
}

test('planDiscovery：解析意图/日文变体并缓存', async () => {
  const calls = { count: 0 };
  const cache = new DiscoveryPlanCache(60_000, () => Date.now(), 10);
  const llm = fakeLlm(
    {
      intent: 'ambiguous',
      variants: [
        { text: '示例企划', kind: 'original' },
        { text: '示例企劃', kind: 'japanese' },
      ],
      keywords: [],
      tags: [],
      includeTalk: false,
      clarification: '你要官方页还是合集？',
    },
    calls,
  );
  const first = await planDiscovery(
    { llm, timeoutMs: 2_000, cache },
    { query: '示例企划' },
  );
  assert.equal(first?.intent, 'ambiguous');
  assert.deepEqual(
    first?.variants.map((variant) => variant.text),
    ['示例企划', '示例企劃'],
  );
  const second = await planDiscovery(
    { llm, timeoutMs: 2_000, cache },
    { query: '示例企划' },
  );
  assert.equal(second?.intent, 'ambiguous');
  assert.equal(calls.count, 1);
});

test('planDiscovery：LLM 失败返回 null，由调用方回退规则变体', async () => {
  const llm = {
    config: () => ({ baseUrl: 'http://fake', apiKey: 'fake', model: 'fake-model' }),
    chat: async () => '',
    complete: async () => {
      throw new Error('upstream down');
    },
  } as unknown as LlmChat;
  const result = await planDiscovery(
    { llm, timeoutMs: 100 },
    { query: '示例企划' },
  );
  assert.equal(result, null);
});
