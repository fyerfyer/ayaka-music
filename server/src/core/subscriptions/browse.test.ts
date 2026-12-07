import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../search/types.js';
import { SubscriptionBrowseService } from './browse.js';

function channel(platform: string, id: string, name: string): ArtistItem {
  return { platform, id, name };
}

function episode(platform: string, id: string, title: string): MusicItem {
  return { platform, id, title, artist: '频道', type: 'podcast', duration: 180 };
}

function result(input: {
  query: string;
  type: 'artist' | 'podcast';
  page?: number;
  containers?: ArtistItem[];
  music?: MusicItem[];
  filteredCount?: number;
  errors?: Array<{ platform: string; error: string }>;
  isEnd?: boolean;
}): SearchAllResponse {
  const containers = input.containers ?? [];
  const music = input.music ?? [];
  const sources = [
    ...(containers.length > 0 || input.type === 'artist'
      ? [{ platform: 'p', status: 'ok' as const, items: containers, ms: 1, isEnd: true }]
      : []),
    ...(music.length > 0 || input.type === 'podcast'
      ? [
          {
            platform: 'q',
            status: 'ok' as const,
            items: music,
            ms: 1,
            isEnd: input.isEnd ?? true,
          },
        ]
      : []),
    ...(input.errors ?? []).map((entry) => ({
      platform: entry.platform,
      status: 'error' as const,
      items: [],
      ms: 1,
      error: entry.error,
    })),
  ];
  return {
    query: input.query,
    page: input.page ?? 1,
    type: input.type,
    head: [...containers, ...music],
    merged: [...containers, ...music],
    music,
    containers,
    sourceCounts: {},
    availableCount: containers.length + music.length,
    totalCount: containers.length + music.length,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: input.filteredCount ?? 0,
    versionFilteredCount: 0,
    searchMs: 1,
    sources,
  };
}

const baseChannels = [channel('netease-podcast', '1', 'Alpha 电台'), channel('bilibili', '9', 'Alpha 搬运')];
const variantChannels = [channel('netease-podcast', '1', 'Alpha 电台'), channel('netease-podcast', '2', 'アルファ 合集')];

test('browse：基础频道 + 变体频道合并去重，单集只按原查询当前页取', async () => {
  const calls: Array<{
    query: string;
    page: number;
    type: 'artist' | 'podcast';
    options: SearchOptions | undefined;
  }> = [];
  const service = new SubscriptionBrowseService({
    searchAll: async (query, page, type, _platforms, options) => {
      calls.push({ query, page, type, options });
      if (type === 'podcast') {
        return result({
          query,
          type,
          page,
          music: [episode('netease-podcast', 'e2', '第二集'), episode('netease-podcast', 'e1', '第一集')],
          filteredCount: 2,
          isEnd: false,
        });
      }
      if (query === 'Alpha') {
        return result({
          query,
          type,
          containers: baseChannels,
          filteredCount: 1,
          errors: [{ platform: 'bilibili', error: '风控' }],
        });
      }
      if (query === 'アルファ') {
        return result({ query, type, containers: variantChannels, filteredCount: 3 });
      }
      return result({ query, type, containers: [], filteredCount: 0 });
    },
    expandQuery: async () => ['アルファ', 'Alpha', 'アルファ 歌单', 'Alpha 精选', '多余变体'],
    now: () => 1_000,
  });

  const output = await service.browse({ query: 'Alpha', page: 3 });

  assert.equal(output.query, 'Alpha');
  assert.deepEqual(output.expandedQueries, ['アルファ', 'アルファ 歌单']);
  assert.deepEqual(
    output.channels.map((entry) => `${entry.platform}:${entry.id}`),
    ['netease-podcast:1', 'bilibili:9', 'netease-podcast:2'],
  );
  // 单集保持上游顺序，且分页参数只作用于单集请求。
  assert.deepEqual(output.episodes.map((entry) => entry.id), ['e2', 'e1']);
  assert.equal(output.page, 3);
  assert.equal(output.hasMoreEpisodes, true);
  assert.equal(output.filteredCount, 6);
  assert.equal(output.sourceErrors['channels:bilibili'], '风控');

  const artistQueries = calls.filter((call) => call.type === 'artist');
  assert.deepEqual(
    artistQueries.map((call) => call.query),
    ['Alpha', 'アルファ', 'アルファ 歌单'],
  );
  assert.ok(artistQueries.every((call) => call.page === 1));
  assert.ok(artistQueries.every((call) => call.options?.containerMode === 'raw'));
  const podcastCalls = calls.filter((call) => call.type === 'podcast');
  assert.equal(podcastCalls.length, 1);
  assert.equal(podcastCalls[0]?.query, 'Alpha');
  assert.equal(podcastCalls[0]?.page, 3);
  assert.equal(podcastCalls[0]?.options?.episodesOnly, true);
});

test('browse：单集检索全部结束/失败时 hasMoreEpisodes=false，变体扩展失败只影响变体', async () => {
  let artistCalls = 0;
  const service = new SubscriptionBrowseService({
    searchAll: async (query, page, type) => {
      if (type === 'artist') {
        artistCalls += 1;
        return result({ query, type, containers: baseChannels, filteredCount: 0 });
      }
      return result({
        query,
        type,
        page,
        music: [episode('netease-podcast', 'e1', '第一集')],
        filteredCount: 0,
        isEnd: true,
        errors: [{ platform: 'bilibili', error: '单集失败' }],
      });
    },
    expandQuery: async () => {
      throw new Error('LLM down');
    },
    now: () => 2_000,
  });

  const output = await service.browse({ query: 'Alpha', page: 1 });

  assert.deepEqual(output.expandedQueries, []);
  assert.equal(artistCalls, 1);
  assert.equal(output.hasMoreEpisodes, false);
  assert.equal(output.sourceErrors['episodes:bilibili'], '单集失败');
  assert.equal(output.elapsedMs, 0);
});

test('browse：已知订阅频道按名字匹配并置顶，且与平台结果去重', async () => {
  const knownHit: ArtistItem = {
    platform: 'netease-podcast',
    id: '2',
    name: '示例频道',
    kind: 'podcast_channel',
    worksCount: 3895,
    fans: 4005,
  };
  const knownMiss: ArtistItem = {
    platform: 'netease-podcast',
    id: '99',
    name: '无关频道',
    kind: 'podcast_channel',
  };
  const service = new SubscriptionBrowseService({
    searchAll: async (query, page, type) =>
      type === 'podcast'
        ? result({ query, type, page, music: [], isEnd: true })
        : result({
            query,
            type,
            containers: [
              { platform: 'netease-podcast', id: '1', name: '唱见 A' },
              { platform: 'netease-podcast', id: '2', name: '示例频道' },
            ],
          }),
    expandQuery: async () => [],
    listKnownChannels: async () => [knownHit, knownMiss],
    now: () => 1_000,
  });

  const output = await service.browse({ query: '示例' });
  assert.deepEqual(
    output.channels.map((entry) => entry.id),
    ['2', '1'],
  );
  assert.equal(output.channels[0]?.worksCount, 3895);
});

test('browse：单集只用通用 artistId/album/publishedAt 反推频道，不读平台私有 extra', async () => {
  const service = new SubscriptionBrowseService({
    searchAll: async (query, page, type) =>
      type === 'podcast'
        ? result({
            query,
            type,
            page,
            music: [
              {
                platform: 'demo-podcast',
                id: 'ep1',
                title: '第一集',
                artist: '上传者',
                album: '示例频道',
                artistId: 'channel-1',
                publishedAt: 1_700_000_000,
                type: 'podcast',
                cover: 'https://example.com/cover.jpg',
                extra: { radioSubCount: 9999, radioProgramCount: 120 },
              },
            ],
            isEnd: true,
          })
        : result({ query, type, containers: [] }),
    now: () => 1_000,
  });
  const output = await service.browse({ query: '示例' });
  assert.equal(output.channels.length, 1);
  assert.deepEqual(output.channels[0], {
    platform: 'demo-podcast',
    id: 'channel-1',
    name: '示例频道',
    kind: 'podcast_channel',
    avatar: 'https://example.com/cover.jpg',
    ownerName: '上传者',
    lastPublishedAt: 1_700_000_000,
  });
});
