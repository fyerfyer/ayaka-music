import { test } from 'node:test';
import { z } from 'zod';
import assert from 'node:assert/strict';
import type { LlmChat } from '../../llm/gateway.js';
import { DiscoveryRankCache, rankCandidates } from './llm-rank.js';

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

const input = {
  query: '示例企划',
  intent: 'ambiguous',
  includeTalk: false,
  candidates: [
    {
      key: 'netease-podcast:1212025698',
      name: '【自用】示例企劃',
      platform: 'netease-podcast',
      kind: 'podcast_channel',
      latestTitles: ['[歌枠] 示例曲 covered by 示例唱见'],
    },
    {
      key: 'netease-music:artist',
      name: '示例企劃',
      platform: 'netease-music',
      kind: 'artist',
      latestTitles: ['瑠璃ノ誓'],
    },
  ],
};

test('rankCandidates：只接受候选内 key，保留顺序并缓存', async () => {
  const calls = { count: 0 };
  const cache = new DiscoveryRankCache(60_000, () => Date.now(), 10);
  const llm = fakeLlm(
    {
      ranked: [
        {
          key: 'netease-podcast:1212025698',
          role: 'collection',
          ownership: 'fan',
          queryFit: 0.95,
          musicFit: 0.95,
          confidence: 0.9,
          bucket: 'candidate',
          reason: '自用合集，音乐占比高',
        },
        {
          key: 'unknown:key',
          role: 'creator',
          ownership: 'self',
          queryFit: 1,
          musicFit: 1,
          confidence: 1,
          bucket: 'candidate',
          reason: 'should be ignored',
        },
        {
          key: 'netease-music:artist',
          role: 'creator',
          ownership: 'self',
          queryFit: 1,
          musicFit: 1,
          confidence: 0.95,
          bucket: 'candidate',
          reason: '官方歌手页',
        },
      ],
      bestKey: 'netease-podcast:1212025698',
    },
    calls,
  );
  const first = await rankCandidates({ llm, timeoutMs: 2_000, cache }, input);
  assert.equal(first?.verdicts.size, 2);
  assert.deepEqual(first?.order, ['netease-podcast:1212025698', 'netease-music:artist']);
  assert.equal(first?.bestKey, 'netease-podcast:1212025698');
  assert.equal(first?.verdicts.has('unknown:key'), false);

  const second = await rankCandidates({ llm, timeoutMs: 2_000, cache }, input);
  assert.equal(second?.cached, true);
  assert.equal(calls.count, 1);
});

test('rankCandidates：LLM 失败返回 null，由调用方回退规则分桶', async () => {
  const llm = {
    config: () => ({ baseUrl: 'http://fake', apiKey: 'fake', model: 'fake-model' }),
    chat: async () => '',
    complete: async () => {
      throw new Error('upstream down');
    },
  } as unknown as LlmChat;
  const result = await rankCandidates({ llm, timeoutMs: 100 }, input);
  assert.equal(result, null);
});
