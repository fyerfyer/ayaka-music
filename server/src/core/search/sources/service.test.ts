import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistItem, MusicItem, SearchPageResult } from '@ayaka-music-pipe/plugin-sdk';
import {
  DirectSourceExecutor,
  SearchService,
  type SearchRegistry,
} from './service.js';
import { SourceCircuitBreaker } from '../../runtime/circuit-breaker.js';

function item(platform: string, id: string, title: string, artist = '歌手'): MusicItem {
  return { platform, id, title, artist };
}

function registry(
  data: Record<string, Array<MusicItem | ArtistItem>>,
  calls?: Map<string, number>,
): SearchRegistry {
  return {
    searchPlatforms: () => Object.keys(data),
    searchSource: async (platform: string): Promise<
      { status: 'ok'; result: SearchPageResult; ms: number }
    > => {
      calls?.set(platform, (calls?.get(platform) ?? 0) + 1);
      return { status: 'ok', result: { isEnd: true, data: data[platform] ?? [] }, ms: 1 };
    },
    lyricsPlatforms: () => ['p'],
  };
}

function service(
  reg: SearchRegistry,
  options: Partial<ConstructorParameters<typeof SearchService>[2]> = {},
): SearchService {
  return new SearchService(reg, new DirectSourceExecutor(reg), {
    deadlineMs: 1_000,
    cacheTtlMs: 60_000,
    defaultLimit: 30,
    ...options,
  });
}

test('SearchService：同源同 query 命中源级缓存，不重复调用插件', async () => {
  const calls = new Map<string, number>();
  const reg = registry({ p: [item('p', '1', 'Snow halation')] }, calls);
  const search = service(reg);
  const first = await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  const second = await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  assert.equal(calls.get('p'), 1);
  assert.equal(first.music.length, 1);
  assert.equal(first.sources[0]?.cached, false);
  assert.equal(second.music.length, 1);
  assert.equal(second.sources[0]?.cached, true);
});

test('SearchService：聚合结果缓存命中时不再调用插件/裁判', async () => {
  const calls = new Map<string, number>();
  const reg = registry({ p: [item('p', '1', 'Snow halation')] }, calls);
  const search = service(reg, { cacheTtlMs: 0, resultCacheTtlMs: 60_000 });
  const first = await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  const second = await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  assert.equal(first.cached, undefined);
  assert.equal(second.cached, true);
  assert.equal(second.searchMs, 0);
  assert.equal(calls.get('p'), 1);
});

test('SearchService：播客搜索默认跳过音乐噪音裁判', async () => {
  let noiseCalls = 0;
  const noiseJudge = {
    mode: () => 'budget' as const,
    maxItems: () => 16,
    budgetMs: () => 1_000,
    judge: async () => {
      noiseCalls += 1;
      return { dropped: [], timedOut: false };
    },
  };
  const reg = registry({ p: [item('p', '1', 'Snow halation')] });
  const search = service(reg, { cacheTtlMs: 0, noiseJudge });
  await search.search({ query: 'Alpha', type: 'podcast', limit: 10 });
  assert.equal(noiseCalls, 0);
  await search.search({ query: 'Alpha', type: 'music', limit: 10 });
  assert.equal(noiseCalls, 1);
});

test('SearchService：lyrics seed 不进入源缓存，两个 seed 得到不同排序', async () => {
  const reg = registry({
    p: [
      item('p', 'a', 'Snow halation', 'Artist A'),
      item('p', 'b', 'Snow halation', 'Artist B'),
    ],
  });
  const search = service(reg);
  const seedA: MusicItem = item('bilibili', 'seed-a', 'Snow halation', 'Artist A');
  const seedB: MusicItem = item('bilibili', 'seed-b', 'Snow halation', 'Artist B');
  const first = await search.search({
    query: 'Snow halation',
    type: 'music',
    profile: 'lyrics',
    seed: seedA,
    limit: 3,
    includeTail: false,
  });
  const second = await search.search({
    query: 'Snow halation',
    type: 'music',
    profile: 'lyrics',
    seed: seedB,
    limit: 3,
    includeTail: false,
  });
  assert.equal(first.music[0]?.artist, 'Artist A');
  assert.equal(second.music[0]?.artist, 'Artist B');
});

test('SearchService：同名容器跨平台不去重，官方歌手不被 B 站同名小号顶掉', async () => {
  const official: ArtistItem = {
    platform: 'netease-music',
    id: 'official',
    name: 'Alpha',
    worksCount: 266,
  };
  const small: ArtistItem = { platform: 'bilibili', id: 'small', name: 'Alpha', worksCount: 3 };
  const reg = registry({ p: [small], q: [official] });
  const result = await service(reg).search({
    query: 'Alpha',
    type: 'artist',
    limit: 10,
    includeTail: false,
  });
  assert.equal(result.containers.length, 2);
  assert.equal(result.containers[0]?.id, 'official');
  assert.equal(result.containers[1]?.id, 'small');
});

test('SearchService：podcast 容器与音乐分离，频道排在 merged 前面', async () => {
  const channel: ArtistItem = { platform: 'p', id: 'c1', name: '频道' };
  const episode = { ...item('p', 'e1', '节目'), type: 'podcast' as const };
  const reg = registry({ p: [channel, episode] });
  const result = await service(reg).search({
    query: '节目',
    type: 'podcast',
    limit: 10,
    includeTail: false,
  });
  assert.equal(result.music.length, 1);
  assert.equal(result.containers.length, 1);
  assert.equal(result.merged[0]?.platform, 'p');
  assert.equal((result.merged[0] as ArtistItem).name, '频道');
});

test('SearchService：sourceCounts 来自真实 head，不把 tail 算进配额', async () => {
  const many = Array.from({ length: 100 }, (_, i) => item('p', `p${i}`, `P ${i}`));
  const few = [item('q', 'q0', 'Q 0')];
  const reg = registry({ p: many, q: few });
  const result = await service(reg).search({ query: 'P', limit: 30, includeTail: false });
  assert.equal(result.merged.length, 19);
  assert.equal(result.sourceCounts.p, 18);
  assert.equal(result.sourceCounts.q, 1);
  assert.ok(result.availableCount > result.merged.length);
});

test('SearchService：filterVersions=false 完全跳过版本硬过滤', async () => {
  const reg = registry({
    p: [
      item('p', 'orig', 'Snow halation'),
      item('p', 'inst', 'Snow halation (Instrumental)'),
    ],
  });
  const search = service(reg);
  const filtered = await search.search({
    query: 'Snow halation',
    type: 'music',
    limit: 10,
    includeTail: false,
    filterVersions: true,
  });
  assert.deepEqual(filtered.music.map((entry) => entry.id), ['orig']);
  assert.equal(filtered.versionFilteredCount, 1);

  const unfiltered = await search.search({
    query: 'Snow halation',
    type: 'music',
    limit: 10,
    includeTail: false,
    filterVersions: false,
  });
  assert.deepEqual(unfiltered.music.map((entry) => entry.id).sort(), ['inst', 'orig']);
  assert.equal(unfiltered.versionFilteredCount, 0);
});

test('SearchService：raw 返回原始条目，不做听书/版本过滤', async () => {
  const reg = registry({
    p: [
      item('p', 'book', '某书 有声书 全集'),
      item('p', 'inst', 'Snow halation (Instrumental)'),
    ],
  });
  const result = await service(reg).search({
    query: 'Snow halation',
    type: 'music',
    raw: true,
    includeTail: false,
  });
  assert.deepEqual(result.music.map((entry) => entry.id), ['book', 'inst']);
  assert.equal(result.filteredCount, 0);
});

test('SearchService：并发同源查询 single-flight，只打一次插件', async () => {
  let calls = 0;
  let release!: (value: { status: 'ok'; result: SearchPageResult; ms: number }) => void;
  const gate = new Promise<{ status: 'ok'; result: SearchPageResult; ms: number }>((resolve) => {
    release = resolve;
  });
  const reg: SearchRegistry = {
    searchPlatforms: () => ['p'],
    searchSource: async () => {
      calls += 1;
      return gate;
    },
    lyricsPlatforms: () => [],
  };
  const search = service(reg);
  const first = search.search({ query: 'same', limit: 5, includeTail: false });
  const second = search.search({ query: 'same', limit: 5, includeTail: false });
  await Promise.resolve();
  release({ status: 'ok', result: { isEnd: true, data: [item('p', '1', 'same')] }, ms: 1 });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(a.music.length, 1);
  assert.equal(b.music.length, 1);
});

test('SearchService：containerMode raw 保留容器顺序、仍过滤听书，并进入结果缓存键', async () => {
  const fan: ArtistItem = {
    platform: 'p',
    id: 'fan',
    name: 'Alpha 粉丝频道',
    fans: 10,
    worksCount: 1,
  };
  const exact: ArtistItem = { platform: 'q', id: 'exact', name: 'Alpha', worksCount: 10 };
  const noise: ArtistItem = { platform: 'p', id: 'book', name: '某书 有声书 全集' };
  const reg = registry({ p: [fan, noise], q: [exact] });
  const search = service(reg, { cacheTtlMs: 60_000, resultCacheTtlMs: 60_000 });

  const raw = await search.search({
    query: 'Alpha',
    type: 'artist',
    containerMode: 'raw',
    limit: 10,
    includeTail: false,
  });
  assert.deepEqual(raw.containers.map((entry) => entry.id), ['fan', 'exact']);
  assert.equal(raw.filteredCount, 1);

  const rawAgain = await search.search({
    query: 'Alpha',
    type: 'artist',
    containerMode: 'raw',
    limit: 10,
    includeTail: false,
  });
  assert.equal(rawAgain.cached, true);

  const auto = await search.search({
    query: 'Alpha',
    type: 'artist',
    limit: 10,
    includeTail: false,
  });
  assert.deepEqual(auto.containers.map((entry) => entry.id), ['exact', 'fan']);
  assert.equal(auto.cached, undefined);
});

test('SearchService：type=podcast 强制 podcast profile，保留上游顺序并硬过滤听书', async () => {
  const reg = registry({
    p: [
      item('p', 'late', 'Zzz 无关标题'),
      item('p', 'book', '《三体》有声书 全集'),
      item('p', 'exact', 'Snow halation'),
    ],
  });
  const result = await service(reg).search({
    query: 'Snow halation',
    type: 'podcast',
    profile: 'agent',
    limit: 10,
    includeTail: false,
  });
  assert.deepEqual(result.music.map((entry) => entry.id), ['late', 'exact']);
  assert.equal(result.filteredCount, 1);
});

test('SourceCache：episodesOnly 进入缓存键，单集/完整搜索不共享缓存', async () => {
  const calls: Array<boolean> = [];
  const reg: SearchRegistry = {
    searchPlatforms: () => ['p'],
    searchSource: async (
      _platform,
      _query,
      _page,
      _type,
      context,
    ): Promise<{ status: 'ok'; result: SearchPageResult; ms: number }> => {
      calls.push(context.episodesOnly === true);
      return {
        status: 'ok',
        result: {
          isEnd: true,
          data: [item('p', context.episodesOnly ? 'episode' : 'channel', 'pack')],
        },
        ms: 1,
      };
    },
    lyricsPlatforms: () => [],
  };
  const search = service(reg);
  const full = await search.search({ query: 'Alpha', type: 'podcast', limit: 10 });
  const episodes = await search.search({
    query: 'Alpha',
    type: 'podcast',
    episodesOnly: true,
    limit: 10,
  });
  assert.deepEqual(calls, [false, true]);
  assert.equal(full.music[0]?.id, 'channel');
  assert.equal(episodes.music[0]?.id, 'episode');
  assert.equal(episodes.sources[0]?.cached, false);
});

test('SearchService：sourcePriority 进入聚合结果缓存键', async () => {
  const calls = new Map<string, number>();
  const reg = registry({ p: [item('p', 'a', 'Snow halation')], q: [item('q', 'b', 'Snow halation')] }, calls);
  const search = service(reg, { cacheTtlMs: 0, resultCacheTtlMs: 60_000 });
  const first = await search.search({
    query: 'Snow halation',
    limit: 10,
    includeTail: false,
    sourcePriority: ['p', 'q'],
  });
  const second = await search.search({
    query: 'Snow halation',
    limit: 10,
    includeTail: false,
    sourcePriority: ['q', 'p'],
  });
  assert.equal(first.cached, undefined);
  assert.equal(second.cached, undefined, '不同 sourcePriority 不能共用聚合缓存');
  assert.equal(calls.get('p'), 2);
  assert.equal(calls.get('q'), 2);
});

test('SearchService：命中源缓存不重置熔断器', async () => {
  const calls = new Map<string, number>();
  const reg = registry({ p: [item('p', '1', 'Snow halation')] }, calls);
  const breaker = new SourceCircuitBreaker({ failureThreshold: 1, cooldownMs: 60_000 });
  const search = service(reg, { cacheTtlMs: 60_000, resultCacheTtlMs: 0, circuitBreaker: breaker });
  await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  breaker.recordFailure('p', '缓存后上游故障');
  assert.equal(breaker.snapshot('p').state, 'open');

  const cached = await search.search({ query: 'Snow halation', limit: 10, includeTail: false });
  assert.equal(cached.sources[0]?.cached, true);
  assert.equal(calls.get('p'), 1, '缓存命中不发起真实请求');
  assert.equal(breaker.snapshot('p').state, 'open', '缓存命中不得 recordSuccess 关闭熔断');
});

test('SearchService：共享 single-flight 不绑定第一个调用者的短 deadline', async () => {
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reg: SearchRegistry = {
    searchPlatforms: () => ['p'],
    searchSource: async (): Promise<{ status: 'ok'; result: SearchPageResult; ms: number }> => {
      calls += 1;
      await gate;
      return { status: 'ok', result: { isEnd: true, data: [item('p', '1', 'shared')] }, ms: 1 };
    },
    lyricsPlatforms: () => [],
  };
  const search = service(reg, { cacheTtlMs: 60_000 });
  const first = search.collect({ query: 'same', page: 1, type: 'music', deadlineMs: 80 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const second = search.collect({ query: 'same', page: 1, type: 'music', deadlineMs: 800 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  const [short, long] = await Promise.all([first, second]);
  assert.equal(calls, 1, '同 key 只打一次上游');
  assert.equal(short.sources[0]?.status, 'timeout');
  assert.equal(long.sources[0]?.status, 'ok', '第二个调用者仍拿到结果');
  assert.equal(long.entries.length, 1);
});

test('SearchService：调用者取消不把熔断器打开', async () => {
  const breaker = new SourceCircuitBreaker({ failureThreshold: 1, cooldownMs: 60_000 });
  const reg: SearchRegistry = {
    searchPlatforms: () => ['p'],
    searchSource: (_platform, _query, _page, _type, context) =>
      new Promise((_resolve, reject) => {
        context.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      }),
    lyricsPlatforms: () => [],
  };
  const search = service(reg, { cacheTtlMs: 0, circuitBreaker: breaker });
  const controller = new AbortController();
  const pending = search.collect({
    query: 'x',
    page: 1,
    type: 'music',
    deadlineMs: 5_000,
    signal: controller.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort(new Error('客户端断开'));
  const out = await pending;
  assert.equal(out.sources[0]?.status, 'error');
  assert.equal(breaker.snapshot('p').state, 'closed');
  assert.equal(breaker.snapshot('p').failures, 0);
});
