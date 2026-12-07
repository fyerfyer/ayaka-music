import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../../llm/gateway.js';
import {
  LyricsReranker,
  buildRerankMessages,
  normalizeRanking,
  toRerankCandidate,
  type LyricsRerankCandidate,
} from './rerank.js';
import type { LyricsCandidate, LyricsPlan } from './types.js';

const item: MusicItem = {
  platform: 'local',
  id: 'local-1',
  title: '示例曲 covered by 示例歌手',
  artist: '示例上传者',
  duration: 158,
};

const plan: LyricsPlan = {
  titles: ['示例曲'],
  artists: [],
  confidence: 'medium',
  version: 4,
  origin: 'llm',
  source: 'llm',
  reasons: [],
};

function candidate(provider: string, providerId: string, withTranslation: boolean): LyricsCandidate {
  return {
    provider,
    providerId,
    title: '示例曲',
    artists: ['米津玄師'],
    duration: 151,
    lrc: '[ti:示例曲]\n[ar:米津玄師]\n[00:01.00]line one\n[00:02.00]line two',
    tlyric: withTranslation ? '[00:01.00]第一行' : null,
    romalrc: withTranslation ? '[00:01.00]line one' : null,
  };
}

function input(provider: string, providerId: string, withTranslation: boolean): LyricsRerankCandidate {
  return toRerankCandidate(candidate(provider, providerId, withTranslation));
}

function fakeLlm(reply: {
  ranking: number[];
  sameWork: boolean;
  confidence: 'high' | 'medium' | 'low';
  reason?: string;
}): LlmChat & { calls: number } {
  const llm = {
    calls: 0,
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: async () => {
      throw new Error('unused');
    },
    complete: (async () => {
      llm.calls += 1;
      return reply;
    }) as unknown as LlmChat['complete'],
  };
  return llm;
}

test('rerank：消息包含 source/plan/候选预览与翻译标记', () => {
  const messages = buildRerankMessages(item, plan, [
    input('cross-source', '2745026895', true),
    input('lrclib', '1', false),
  ]);
  assert.equal(messages[0]!.role, 'system');
  assert.match(String(messages[0]!.content), /hasTranslation/);
  const payload = JSON.parse(
    /^<untrusted_source_data>\n([\s\S]*)\n<\/untrusted_source_data>$/.exec(
      String(messages[1]!.content),
    )![1]!,
  );
  assert.equal(payload.source.title, '示例曲 covered by 示例歌手');
  assert.equal(payload.plan.titles[0], '示例曲');
  assert.equal(payload.candidates[0].hasTranslation, true);
  assert.equal(payload.candidates[0].preview.length, 2);
  assert.equal(payload.candidates[1].hasTranslation, false);
});

test('rerank：有候选就排序，单候选也会调用 LLM', async () => {
  const llm = fakeLlm({ ranking: [0], sameWork: true, confidence: 'high' });
  const reranker = new LyricsReranker({ llm });
  const verdict = await reranker.rank(item, plan, [input('lrclib', '1', false)]);
  assert.deepEqual(verdict?.ranking, [0]);
  assert.equal(verdict?.sameWork, true);
  assert.equal(llm.calls, 1);
});

test('rerank：LLM 排序写入缓存，二次命中不再调用', async () => {
  const llm = fakeLlm({ ranking: [1, 0], sameWork: true, confidence: 'high', reason: '同曲优先译文' });
  const reranker = new LyricsReranker({ llm });
  const candidates = [input('lrclib', '1', false), input('cross-source', '2', true)];
  const first = await reranker.rank(item, plan, candidates);
  assert.deepEqual(first?.ranking, [1, 0]);
  assert.equal(first?.source, 'llm');
  const second = await reranker.rank(item, plan, candidates);
  assert.deepEqual(second?.ranking, [1, 0]);
  assert.equal(second?.source, 'cache');
  assert.equal(llm.calls, 1);
});

test('normalizeRanking：去重/去越界/补全缺失下标', () => {
  assert.deepEqual(normalizeRanking([2, 0, 2, 9, -1], 4), [2, 0, 1, 3]);
  assert.deepEqual(normalizeRanking([1], 3), [1, 0, 2]);
});

test('rerank：高置信 none 保留 sameWork=false，由 engine 决定否决', async () => {
  const llm = fakeLlm({ ranking: [0, 1], sameWork: false, confidence: 'high', reason: '都不是同一首' });
  const reranker = new LyricsReranker({ llm });
  const verdict = await reranker.rank(item, plan, [input('a', '1', false), input('b', '2', false)]);
  assert.equal(verdict?.sameWork, false);
  assert.equal(verdict?.confidence, 'high');
  assert.deepEqual(verdict?.ranking, [0, 1]);
});

test('rerank：缓存有上限，超过 maxEntries 后最旧条目被淘汰', async () => {
  const llm = fakeLlm({ ranking: [0], sameWork: true, confidence: 'high' });
  const reranker = new LyricsReranker({ llm });
  const candidates = [input('lrclib', '1', false)];
  for (let index = 0; index < 201; index += 1) {
    await reranker.rank({ ...item, id: `local-${index}` }, plan, candidates);
  }
  assert.equal(llm.calls, 201);
  // 第一条已被插入序淘汰，重新排序会再次调用 LLM。
  await reranker.rank({ ...item, id: 'local-0' }, plan, candidates);
  assert.equal(llm.calls, 202);
});
