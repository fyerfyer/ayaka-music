import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { SubscriptionDiscoveryService } from './index.js';
import type { PluginManager } from '../../plugin-host/index.js';
import type { SubscriptionStore } from '../store.js';
import type { SearchAllResponse } from '../../search/types.js';

function artist(name: string, id: string): ArtistItem {
  return {
    platform: 'netease-podcast',
    id,
    name,
    description: name.includes('Mafumafu') ? 'male utaite' : 'female utaite',
    fans: 1000,
    worksCount: 20,
    ownerName: name.includes('Mafumafu') ? 'Mafumafu' : name,
    categories: ['二次元'],
    lastPublishedAt: Math.floor(Date.now() / 1000) - 3 * 86_400,
  };
}

test('SubscriptionDiscoveryService：vocal=female 对已知男声只降权，unknown 保留', async () => {
  const containers = [
    artist('Alpha', '0'),
    artist('Alpha个人向（Mafumafu）', '1'),
    artist('Alpha个人向', '2'),
    artist('Alpha_未知', '3'),
  ];
  const service = new SubscriptionDiscoveryService({
    searchAll: async () =>
      ({
        containers,
        music: [],
        sources: [],
        sourceCounts: {},
        head: [],
        merged: [],
        availableCount: containers.length,
        totalCount: containers.length,
        deadlineExceeded: false,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        filteredCount: 0,
        versionFilteredCount: 0,
        searchMs: 1,
      }) as unknown as SearchAllResponse,
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
      getLatestItems: async () => ({ isEnd: true, data: [] }),
    } as unknown as PluginManager,
    store: { getSubscriptionByTarget: () => null } as unknown as SubscriptionStore,
    now: () => Date.now(),
  });
  const result = await service.discover({
    queries: ['Alpha'],
    platforms: ['netease-podcast'],
    limit: 10,
    previewEpisodes: 0,
    vocal: 'female',
  });
  assert.deepEqual(
    result.candidates.map((candidate) => candidate.name),
    ['Alpha'],
  );
  assert.ok(result.fuzzy.some((candidate) => candidate.name === 'Alpha个人向'));
  assert.ok(result.fuzzy.some((candidate) => candidate.name === 'Alpha_未知'));
  assert.ok(result.fuzzy.some((candidate) => candidate.name.includes('Mafumafu')));
  assert.ok(!result.candidates.some((candidate) => candidate.name.includes('Mafumafu')));
});

test('SubscriptionDiscoveryService：标签探索与精确结果分开，不把 Ado/Reol 混进 Alpha', async () => {
  const service = new SubscriptionDiscoveryService({
    searchAll: async (query) =>
      ({
        containers:
          query === 'Alpha'
            ? [artist('Alpha', '10')]
            : query === 'Ado' || query === 'utaite'
              ? [artist('Ado频道', '20')]
              : [],
        music: [],
        sources: [],
        sourceCounts: {},
        head: [],
        merged: [],
        availableCount: 1,
        totalCount: 1,
        deadlineExceeded: false,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        filteredCount: 0,
        versionFilteredCount: 0,
        searchMs: 1,
      }) as unknown as SearchAllResponse,
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
      getLatestItems: async () => ({ isEnd: true, data: [] }),
    } as unknown as PluginManager,
    store: { getSubscriptionByTarget: () => null } as unknown as SubscriptionStore,
    taste: {
      get: () =>
        ({
          favoriteArtists: ['Alpha'],
          voiceHints: { female: [], male: [], group: [], exceptions: [] },
          maleExceptions: [],
          auto: { topArtists: [] },
        }) as unknown as import('../../agent/taste/types.js').TasteProfile,
    },
    now: () => Date.now(),
  });
  const result = await service.discover({
    queries: ['Alpha'],
    tags: ['utaite'],
    platforms: ['netease-podcast'],
    limit: 5,
    previewEpisodes: 0,
  });
  assert.deepEqual(result.candidates.map((candidate) => candidate.name), ['Alpha']);
  assert.deepEqual(result.explorations.map((candidate) => candidate.name), ['Ado频道']);
  assert.equal(result.explorations[0]?.sourceTag, 'utaite');
});

test('SubscriptionDiscoveryService：名字没有官方账号时，从播客单集反查证据频道', async () => {
  const episodes: MusicItem[] = [
    {
      platform: 'netease-podcast',
      id: 'p1',
      title: 'Aliceを歌ってみた by向日葵',
      artist: '蛯沢真东',
      album: '日本唱见向日葵',
      artistId: 'radio-1',
      type: 'podcast',
    },
    {
      platform: 'netease-podcast',
      id: 'p2',
      title: 'OVERを歌ってみた by向日葵',
      artist: '蛯沢真东',
      album: '日本唱见向日葵',
      artistId: 'radio-1',
      type: 'podcast',
    },
    {
      platform: 'netease-podcast',
      id: 'p3',
      title: '向日葵 cover',
      artist: '今天吃墨西哥咖啡包',
      album: '初心者',
      artistId: 'radio-2',
      type: 'podcast',
    },
    {
      platform: 'netease-podcast',
      id: 'p4',
      title: 'Free 歌ってみた 向日葵',
      artist: '今天吃墨西哥咖啡包',
      album: '初心者',
      artistId: 'radio-2',
      type: 'podcast',
    },
  ];
  const service = new SubscriptionDiscoveryService({
    searchAll: async (query, _page, type) =>
      ({
        containers: [],
        music: type === 'podcast' && query.includes('歌ってみた') ? episodes : [],
        sources: [],
        sourceCounts: {},
        head: [],
        merged: [],
        availableCount: 0,
        totalCount: 0,
        deadlineExceeded: false,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        filteredCount: 0,
        versionFilteredCount: 0,
        searchMs: 1,
      }) as unknown as SearchAllResponse,
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
      searchPlatforms: () => ['netease-podcast'],
      getLatestItems: async () => ({ isEnd: true, data: [] }),
    } as unknown as PluginManager,
    store: { getSubscriptionByTarget: () => null } as unknown as SubscriptionStore,
    config: () => ({
      maxQueries: 8,
      maxAliases: 8,
      maxKeywords: 4,
      maxTags: 2,
      maxPreviews: 10,
      requestGapMs: 0,
      deadlineMs: 5_000,
      aliasLookup: false,
      aliasLookupTimeoutMs: 1_000,
      maxProviderAliases: 0,
      maxEpisodeSearches: 2,
      episodeLimit: 20,
      llm: {
        enabled: false,
        plannerTimeoutMs: 1_000,
        rankerTimeoutMs: 1_000,
        maxCandidates: 8,
        cacheTtlMs: 0,
      },
    }),
    now: () => Date.now(),
  });
  const result = await service.discover({
    queries: ['向日葵'],
    limit: 5,
    previewEpisodes: 0,
  });
  assert.equal(result.candidates.length, 0);
  assert.deepEqual(
    result.episodeChannels.map((candidate) => candidate.name),
    ['日本唱见向日葵', '初心者'],
  );
  assert.equal(result.episodeChannels[0]?.relation, 'fan');
  assert.equal(result.episodeChannels[0]?.ownerName, '蛯沢真东');
  assert.deepEqual(result.episodeChannels[0]?.evidence, [
    'Aliceを歌ってみた by向日葵',
    'OVERを歌ってみた by向日葵',
  ]);
  assert.equal(result.diagnostics.episodeSearches, 2);
  assert.equal(result.diagnostics.episodeMatches, 4);
});

test('SubscriptionDiscoveryService：同一频道跨 origin 只展示一次，并返回诊断', async () => {
  const containers = [artist('Alpha', '30')];
  const service = new SubscriptionDiscoveryService({
    searchAll: async () =>
      ({
        containers,
        music: [],
        sources: [],
        sourceCounts: {},
        head: [],
        merged: [],
        availableCount: 1,
        totalCount: 1,
        deadlineExceeded: false,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        filteredCount: 0,
        versionFilteredCount: 0,
        searchMs: 1,
      }) as unknown as SearchAllResponse,
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
      getLatestItems: async () => ({ isEnd: true, data: [] }),
    } as unknown as PluginManager,
    store: { getSubscriptionByTarget: () => null } as unknown as SubscriptionStore,
    config: () => ({
      maxQueries: 8,
      maxAliases: 8,
      maxKeywords: 4,
      maxTags: 2,
      maxPreviews: 10,
      requestGapMs: 0,
      deadlineMs: 5_000,
      aliasLookup: false,
      aliasLookupTimeoutMs: 1_000,
      maxProviderAliases: 0,
      maxEpisodeSearches: 0,
      episodeLimit: 20,
      llm: {
        enabled: false,
        plannerTimeoutMs: 1_000,
        rankerTimeoutMs: 1_000,
        maxCandidates: 8,
        cacheTtlMs: 0,
      },
    }),
    now: () => Date.now(),
  });
  const result = await service.discover({
    queries: ['Alpha'],
    keywords: ['歌ってみた'],
    platforms: ['netease-podcast'],
    limit: 5,
    previewEpisodes: 0,
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.keywordChannels.length, 0);
  assert.equal(result.diagnostics.searches, 2);
  assert.equal(result.diagnostics.queries.exact, 1);
  assert.equal(result.diagnostics.queries.keyword, 1);
});

test('SubscriptionDiscoveryService：LLM 可把自用合集提升为候选、把误命中歌手放进 rejected', async () => {
  const artistItem: ArtistItem = {
    platform: 'netease-music',
    id: 'artist-1',
    name: '示例企劃',
    kind: 'artist',
    worksCount: 21,
    fans: 0,
    categories: ['二次元'],
  };
  const episode: MusicItem = {
    platform: 'netease-podcast',
    id: 'p1',
    title: '[歌枠] 示例曲 covered by 示例唱见',
    artist: '示例上传者',
    album: '【自用】示例企劃',
    artistId: 'radio-1',
    type: 'podcast',
    duration: 252,
    publishedAt: Math.floor(Date.now() / 1000) - 86_400,
  };
  const response = (containers: ArtistItem[], music: MusicItem[]) =>
    ({
      containers,
      music,
      sources: [],
      sourceCounts: {},
      head: [],
      merged: [],
      availableCount: containers.length + music.length,
      totalCount: containers.length + music.length,
      deadlineExceeded: false,
      judgeTimedOut: false,
      songVersionJudgeTimedOut: false,
      filteredCount: 0,
      versionFilteredCount: 0,
      searchMs: 1,
    }) as unknown as SearchAllResponse;

  const service = new SubscriptionDiscoveryService({
    searchAll: async (query, _page, type) => {
      if (type === 'podcast') return response([], [episode]);
      if (type === 'artist') return response([artistItem], []);
      return response([], []);
    },
    manager: {
      subscriptionTargetKind: (platform: string) =>
        platform === 'netease-music' ? 'artist' : 'podcast_channel',
      searchPlatforms: () => ['netease-music', 'netease-podcast'],
      getLatestItems: async () => ({ isEnd: true, data: [] }),
    } as unknown as PluginManager,
    store: { getSubscriptionByTarget: () => null } as unknown as SubscriptionStore,
    config: () => ({
      maxQueries: 8,
      maxAliases: 8,
      maxKeywords: 4,
      maxTags: 2,
      maxPreviews: 10,
      requestGapMs: 0,
      deadlineMs: 5_000,
      aliasLookup: false,
      aliasLookupTimeoutMs: 1_000,
      maxProviderAliases: 0,
      maxEpisodeSearches: 2,
      episodeLimit: 20,
      llm: {
        enabled: true,
        plannerTimeoutMs: 1_000,
        rankerTimeoutMs: 1_000,
        maxCandidates: 8,
        cacheTtlMs: 0,
      },
    }),
    rankWithLlm: async (input) => ({
      verdicts: new Map(
        input.candidates.map((candidate) => [
          candidate.key,
          candidate.platform === 'netease-podcast'
            ? {
                key: candidate.key,
                role: 'collection' as const,
                ownership: 'fan' as const,
                queryFit: 1,
                musicFit: 1,
                confidence: 0.9,
                bucket: 'candidate' as const,
                reason: '自用合集，音乐为主',
              }
            : {
                key: candidate.key,
                role: 'related' as const,
                ownership: 'self' as const,
                queryFit: 0.3,
                musicFit: 0.5,
                confidence: 0.8,
                bucket: 'reject' as const,
                reason: '不是目标频道',
              },
        ]),
      ),
      order: input.candidates.map((candidate) => candidate.key),
      timedOut: false,
      elapsedMs: 1,
      promptVersion: 'test',
    }),
    now: () => Date.now(),
  });

  const result = await service.discover({
    queries: ['示例企划'],
    limit: 5,
    previewEpisodes: 0,
  });
  assert.equal(result.candidates[0]?.name, '【自用】示例企劃');
  assert.equal(result.candidates[0]?.role, 'collection');
  assert.equal(result.rejected?.[0]?.name, '示例企劃');
  assert.equal(result.llm?.ranker, true);
});

test('SubscriptionDiscoveryService：客户端断开后停止后续搜索', async () => {
  const controller = new AbortController();
  let searches = 0;
  const service = new SubscriptionDiscoveryService({
    searchAll: async () => {
      searches += 1;
      controller.abort();
      return {
        containers: [],
        music: [],
        sources: [],
        sourceCounts: {},
        head: [],
        merged: [],
        availableCount: 0,
        totalCount: 0,
        deadlineExceeded: false,
        judgeTimedOut: false,
        songVersionJudgeTimedOut: false,
        filteredCount: 0,
        versionFilteredCount: 0,
        searchMs: 1,
      } as unknown as SearchAllResponse;
    },
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
    } as unknown as PluginManager,
    store: {} as SubscriptionStore,
    now: () => Date.now(),
  });

  await assert.rejects(
    () =>
      service.discover(
        { query: '唱见', platforms: ['demo-podcast'], previewEpisodes: 0 },
        { signal: controller.signal },
      ),
    /订阅发现已取消/,
  );
  assert.equal(searches, 1);
});

test('SubscriptionDiscoveryService：已取消的 signal 不发起任何搜索', async () => {
  const controller = new AbortController();
  controller.abort();
  let searches = 0;
  const service = new SubscriptionDiscoveryService({
    searchAll: async () => {
      searches += 1;
      throw new Error('should not search');
    },
    manager: {
      subscriptionTargetKind: () => 'podcast_channel',
    } as unknown as PluginManager,
    store: {} as SubscriptionStore,
    now: () => Date.now(),
  });

  await assert.rejects(
    () =>
      service.discover(
        { query: '唱见', platforms: ['demo-podcast'], previewEpisodes: 0 },
        { signal: controller.signal },
      ),
    /订阅发现已取消/,
  );
  assert.equal(searches, 0);
});
