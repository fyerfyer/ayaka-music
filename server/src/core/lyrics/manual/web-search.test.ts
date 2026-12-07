import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../../llm/gateway.js';
import { LyricsWebSearchResolver, type LyricsWebSearchProvider } from './web-search.js';

const item: MusicItem = {
  platform: 'local',
  id: 'local-fortune',
  title: '14.【柊南】正反的命运',
  artist: '玩二次元的',
  duration: 223,
};

function fakeLlm(reply?: unknown, fail = false): LlmChat & { calls: number } {
  const llm = {
    calls: 0,
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: async () => {
      throw new Error('unused');
    },
    complete: (async () => {
      llm.calls += 1;
      if (fail) throw new Error('llm down');
      return reply;
    }) as unknown as LlmChat['complete'],
  };
  return llm;
}

const results = [
  { title: 'ウラオモテ・フォーチュン', url: 'https://example.com/a', snippet: '月刊少女野崎君 ED' },
  { title: '正反的命运', url: 'https://example.com/b', snippet: '翻唱' },
];

function fakeProvider(seen: string[]): LyricsWebSearchProvider {
  return {
    search: async (query, limit) => {
      seen.push(`${query}|${limit}`);
      return results;
    },
  };
}

test('web-search：默认 query 用标题+原曲，过滤无证据/非结果 URL 的候选', async () => {
  const seen: string[] = [];
  const llm = fakeLlm({
    candidates: [
      {
        title: 'ウラオモテ・フォーチュン',
        artists: ['小澤亜李'],
        confidence: 'high',
        evidenceUrl: 'https://example.com/a',
        reason: '结果明确写了动画 ED',
      },
      { title: '没有证据的歌', artists: [], confidence: 'medium', evidenceUrl: '' },
      { title: '伪造证据的歌', artists: [], confidence: 'low', evidenceUrl: 'https://evil.example/x' },
      {
        title: '正反的命运',
        artists: [],
        confidence: 'medium',
        evidenceUrl: 'https://example.com/b',
        reason: '同名翻唱',
      },
    ],
  });
  const resolver = new LyricsWebSearchResolver({ llm, provider: () => fakeProvider(seen) });
  const response = await resolver.search(item);

  assert.equal(response.query, '14.【柊南】正反的命运 原曲');
  assert.deepEqual(seen, ['14.【柊南】正反的命运 原曲|5']);
  assert.equal(response.results.length, 2);
  assert.equal(response.candidates.length, 2);
  assert.equal(response.candidates[0]!.title, 'ウラオモテ・フォーチュン');
  assert.equal(response.candidates[0]!.evidenceUrl, 'https://example.com/a');
  assert.equal(response.candidates[1]!.title, '正反的命运');
  assert.equal(llm.calls, 1);

  // 10 分钟缓存：同 query 不再打 provider / LLM
  await resolver.search(item);
  assert.equal(seen.length, 1);
  assert.equal(llm.calls, 1);
});

test('web-search：显式 query 覆盖默认值', async () => {
  const seen: string[] = [];
  const resolver = new LyricsWebSearchResolver({
    llm: fakeLlm({ candidates: [] }),
    provider: () => fakeProvider(seen),
  });
  const response = await resolver.search(item, 'ウラオモテ・フォーチュン 小澤亜李');
  assert.equal(response.query, 'ウラオモテ・フォーチュン 小澤亜李');
  assert.deepEqual(seen, ['ウラオモテ・フォーチュン 小澤亜李|5']);
});

test('web-search：LLM 失败时返回原始结果和空候选，不抛错', async () => {
  const resolver = new LyricsWebSearchResolver({
    llm: fakeLlm(undefined, true),
    provider: () => fakeProvider([]),
  });
  const response = await resolver.search(item);
  assert.equal(response.results.length, 2);
  assert.deepEqual(response.candidates, []);
});

test('web-search：未配置 provider 时抛错并提示设置项', async () => {
  const resolver = new LyricsWebSearchResolver({
    llm: fakeLlm({ candidates: [] }),
    provider: () => null,
  });
  await assert.rejects(resolver.search(item), /agent\.websearch\.api_key/);
});
