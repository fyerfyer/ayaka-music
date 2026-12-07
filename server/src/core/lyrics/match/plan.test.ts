import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../../llm/gateway.js';
import type { LyricsMatchCacheStore, LyricsMatchRow } from './cache.js';
import { manualMetadataHash, metadataHash } from './cache.js';
import { LYRICS_PLAN_VERSION, LyricsQueryPlanner, buildTagsPlan } from './plan.js';
import { buildProviderQueries } from './query.js';

function fakeLlm(reply?: {
  titles: string[];
  artists: string[];
  coverArtist?: string;
  isCover?: boolean;
  confidence?: 'high' | 'medium' | 'low';
}): LlmChat & { calls: number } {
  const llm = {
    calls: 0,
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: async () => {
      throw new Error('unused');
    },
    complete: (async () => {
      llm.calls += 1;
      return reply ?? { titles: [], artists: [] };
    }) as unknown as LlmChat['complete'],
  };
  return llm;
}

function memoryCache(): LyricsMatchCacheStore & { rows: Map<string, LyricsMatchRow> } {
  const rows = new Map<string, LyricsMatchRow>();
  return {
    rows,
    getLyricsMatch(platform, id) {
      return rows.get(`${platform}:${id}`) ?? null;
    },
    saveLyricsMatchPlan(input) {
      const key = `${input.platform}:${input.id}`;
      rows.set(key, {
        platform: input.platform,
        id: input.id,
        metadata_hash: input.metadataHash,
        plan_json: input.planJson,
        updated_at: new Date().toISOString(),
      });
    },
  };
}

const iii: MusicItem = {
  platform: 'bilibili',
  id: 'BV1Aw4m1i7fU',
  title: '【original anime MV】III【hololive/示例艺人＆可波・卡娜埃露】',
  artist: '示例艺人Official',
  duration: 193,
  extra: { tags: ['hololive', 'サンプルアーティスト', 'Kobo Kanaeru', '示例艺人'] },
};

test('Planner：LLM 抽取原曲身份并缓存高置信 plan', async () => {
  const llm = fakeLlm({
    titles: ['III', 'I I I'],
    artists: ['サンプルアーティスト', '示例艺人', 'Kobo Kanaeru'],
    confidence: 'high',
  });
  const cache = memoryCache();
  const planner = new LyricsQueryPlanner({ llm, cache });
  const plan = await planner.plan(iii);
  assert.ok(plan);
  assert.equal(plan.titles[0], 'III');
  assert.ok(plan.artists.includes('サンプルアーティスト'));
  assert.equal(plan.origin, 'llm');
  assert.equal(plan.source, 'llm');
  assert.equal(plan.version, LYRICS_PLAN_VERSION);
  assert.equal(llm.calls, 1);
  assert.equal(cache.rows.get('bilibili:BV1Aw4m1i7fU')!.metadata_hash, metadataHash(iii));

  const second = await new LyricsQueryPlanner({ llm, cache }).plan(iii);
  assert.ok(second);
  assert.equal(second.source, 'cache');
  assert.equal(llm.calls, 1);
});

test('Planner：LLM 结果与原始标题/tags 无关时返回 null，不回退规则', async () => {
  const llm = fakeLlm({ titles: ['完全无关的歌'], artists: ['未知'], confidence: 'high' });
  const planner = new LyricsQueryPlanner({ llm });
  const plan = await planner.plan(iii);
  assert.equal(plan, null);
  assert.equal(llm.calls, 1);
});

test('Planner：LLM 失败返回 null；连续失败后短熔断', async () => {
  let calls = 0;
  const llm: LlmChat = {
    config: () => ({ baseUrl: 'http://x', apiKey: 'k', model: 'm' }),
    chat: async () => {
      throw new Error('unused');
    },
    complete: (async () => {
      calls += 1;
      throw new Error('llm down');
    }) as unknown as LlmChat['complete'],
  };
  const planner = new LyricsQueryPlanner({ llm });
  assert.equal(await planner.plan(iii), null);
  assert.equal(await planner.plan({ ...iii, id: 'BV2' }), null);
  assert.equal(await planner.plan({ ...iii, id: 'BV3' }), null);
  assert.equal(calls, 3);
  // 熔断窗口内不再调用 LLM
  assert.equal(await planner.plan({ ...iii, id: 'BV4' }), null);
  assert.equal(calls, 3);
});

test('buildTagsPlan：本地文件名里的 ⧸ + covered by 抽出原唱并生成正确查询', () => {
  const plan = buildTagsPlan({
    platform: 'local',
    id: 'local-trick',
    title: 'サンプル曲 ⧸ MIMI covered by 佳鏡院',
    artist: '示例上传者',
    duration: 166,
  });
  assert.equal(plan.titles[0], 'サンプル曲');
  assert.ok(plan.artists.includes('MIMI'));
  assert.ok(plan.artists.includes('佳鏡院'));
  const queries = buildProviderQueries(plan);
  assert.ok(queries.some((query) => query.title === 'サンプル曲' && query.artist === 'MIMI'));
});

test('Planner：tags 模式只信干净元数据和 tags，不调用 LLM', async () => {
  const llm = fakeLlm();
  const planner = new LyricsQueryPlanner({ llm, identityMode: () => 'tags' });
  const plan = await planner.plan({
    platform: 'local',
    id: 'local-1',
    title: '夜に駆ける',
    artist: 'YOASOBI',
    extra: { tags: ['YOASOBI', '4K', '中文字幕'] },
  });
  assert.ok(plan);
  assert.equal(plan.origin, 'tags');
  assert.ok(plan.artists.includes('YOASOBI'));
  assert.ok(!plan.artists.includes('4K'));
  assert.equal(llm.calls, 0);
});

test('buildTagsPlan：没有艺人时置信度降低，泛标题不硬猜', () => {
  const plan = buildTagsPlan({ platform: 'local', id: 'x', title: 'III', artist: '' });
  assert.equal(plan.titles[0], 'III');
  assert.equal(plan.artists.length, 0);
  assert.equal(plan.confidence, 'medium');
});

test('Planner：LLM 的 feat 客串署名不会进入标题/查询', async () => {
  const llm = fakeLlm({
    titles: ['サンプル曲 (feat. 重音テト)'],
    artists: ['MIMI', '重音テト'],
    confidence: 'high',
  });
  const planner = new LyricsQueryPlanner({ llm });
  const plan = await planner.plan({
    platform: 'bilibili',
    id: 'BV1SY1Xz8EJL',
    title: 'サンプル曲（Trick Heart） / MIMI covered by 佳鏡院',
    artist: '佳鏡院official',
    duration: 167,
  });
  assert.ok(plan);
  assert.equal(plan.titles[0], 'サンプル曲');
  const queries = buildProviderQueries(plan);
  assert.ok(queries.length > 0);
  assert.ok(queries.every((query) => query.title === 'サンプル曲'));
});

test('buildProviderQueries：泛标题不生成 title-only，并保留艺人别名', () => {
  const queries = buildProviderQueries({
    titles: ['III', 'I I I'],
    artists: ['サンプルアーティスト', '示例艺人', 'Kobo Kanaeru'],
    confidence: 'high',
  });
  assert.ok(queries.length > 0);
  assert.ok(queries.every((query) => query.artist.length > 0));
  assert.ok(queries.some((query) => query.title === 'III' && query.artist === 'サンプルアーティスト'));
});

test('Planner：内嵌描述里的原名成为可信标题', async () => {
  const llm = fakeLlm({
    titles: ['mellow birthday·eve', '悠然的生日前夜'],
    artists: ['ユジー'],
    coverArtist: '柊南',
    isCover: true,
    confidence: 'high',
  });
  const planner = new LyricsQueryPlanner({ llm });
  const plan = await planner.plan({
    platform: 'local',
    id: 'local-mellow',
    title: '19.【柊南】悠然的生日前夜',
    artist: '玩二次元的',
    duration: 210,
    extra: {
      embedded: {
        source: 'netease-163',
        kind: 'dj',
        description: '我唱了尤吉的mellow birthday·eve',
      },
    },
  });
  assert.ok(plan);
  assert.equal(plan.titles[0], 'mellow birthday·eve');
  assert.equal(plan.confidence, 'high');
  assert.ok(plan.titles.includes('悠然的生日前夜'));
});

test('Planner：手动 plan 不受 LYRICS_PLAN_VERSION 升级影响', () => {
  const item: MusicItem = { platform: 'local', id: 'manual-old', title: '某曲', artist: '某艺人' };
  const cache = memoryCache();
  cache.rows.set('local:manual-old', {
    platform: 'local',
    id: 'manual-old',
    metadata_hash: manualMetadataHash(item),
    plan_json: JSON.stringify({
      titles: ['某曲'],
      artists: ['某艺人'],
      confidence: 'high',
      version: 1,
      origin: 'manual',
      source: 'manual',
      reasons: ['manual'],
    }),
    updated_at: new Date().toISOString(),
  });
  const plan = new LyricsQueryPlanner({ llm: fakeLlm(), cache }).cachedPlan(item);
  assert.ok(plan);
  assert.equal(plan.origin, 'manual');
  assert.deepEqual(plan.titles, ['某曲']);
});
