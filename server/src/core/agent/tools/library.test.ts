import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type {
  DownloadedTrackHit,
  HistoryRow,
  LocalTrackView,
  PlaylistRow,
  TrackRow,
} from '../../library/index.js';
import { createLibraryTool, type LibraryToolSource } from './library.js';

function track(partial: Partial<MusicItem> & { id?: string } = {}): MusicItem {
  return {
    platform: 'local',
    id: 'L1',
    title: '本地曲',
    artist: 'Alpha',
    album: '测试专辑',
    duration: 180,
    playable: true,
    ...partial,
  };
}

function localView(partial: Partial<MusicItem> = {}, extra: { path?: string; addedAt?: string; hasLyrics?: boolean } = {}): LocalTrackView {
  return {
    item: track(partial),
    path: extra.path ?? '/home/user/Music/secret.mp3',
    missing: false,
    coverPath: null,
    lyricsSource: null,
    lyricsSynced: null,
    hasLyrics: extra.hasLyrics ?? false,
    addedAt: extra.addedAt ?? '2026-12-01 10:00:00',
    scannedAt: '2026-12-01 10:00:00',
  };
}

function downloadHit(partial: Partial<MusicItem> = {}): DownloadedTrackHit {
  return {
    item: track({ platform: 'bilibili', id: 'BV1', title: '下载曲', artist: '唱见', ...partial }),
    downloadedAt: '2026-12-07 02:00:00',
    hasLyrics: true,
  };
}

function playlist(id: number, name: string, itemCount = 0): PlaylistRow {
  return {
    id,
    name,
    created_at: '2026-12-01 00:00:00',
    updated_at: '2026-12-01 00:00:00',
    item_count: itemCount,
  };
}

function historyRow(trackRow: TrackRow | null): HistoryRow {
  return {
    id: 1,
    platform: trackRow?.platform ?? 'local',
    track_id: trackRow?.id ?? 'L1',
    played_at: '2026-12-07 02:24:02',
    track: trackRow,
  };
}

function trackRow(partial: Partial<TrackRow> = {}): TrackRow {
  return {
    platform: 'local',
    id: 'L1',
    title: '本地曲',
    artist: 'Alpha',
    album: '测试专辑',
    cover: null,
    duration: 180,
    type: 'music',
    playable: 1,
    extra: null,
    created_at: '2026-12-01 00:00:00',
    updated_at: '2026-12-01 00:00:00',
    ...partial,
  };
}

function fakeSource(overrides: Partial<LibraryToolSource> = {}): LibraryToolSource {
  return {
    localStats: () => ({ tracks: 1427, albums: 329, artists: 284, missing: 0 }),
    listLocalTracks: () => ({ items: [], total: 0 }),
    listDownloadedTracks: () => ({ items: [], total: 0 }),
    listPlaylists: () => [],
    getPlaylist: () => null,
    getPlaylistItems: () => [],
    recentHistory: () => [],
    historyCount: () => 0,
    findLocalPath: () => null,
    ...overrides,
  };
}

test('library overview：统计、歌单与订阅计数，不包含文件路径', async () => {
  const tool = createLibraryTool({
    library: fakeSource({
      listDownloadedTracks: () => ({ items: [], total: 44 }),
      listPlaylists: () => [playlist(16, '缪斯', 24), playlist(21, '歌单1', 3)],
    }),
    subscriptionStats: () => ({ groups: 0, sources: 10, unread: 1 }),
  });
  const input = tool.inputSchema.parse({ action: 'overview' });
  const output = (await tool.execute(input, { toolCallId: 'c1' })) as {
    action: string;
    local: { tracks: number };
    downloads: { tracks: number };
    playlistTotal: number;
    playlists: Array<{ id: number; name: string }>;
    subscriptions: { sources: number; unread: number };
  };
  assert.equal(output.action, 'overview');
  assert.equal(output.local.tracks, 1427);
  assert.equal(output.downloads.tracks, 44);
  assert.equal(output.playlistTotal, 2);
  assert.equal(output.playlists[0]!.name, '缪斯');
  assert.equal(output.subscriptions.sources, 10);
  const text = tool.toModelOutput!({ input, output }).value;
  assert.match(text, /本地 1427 首/);
  assert.match(text, /已下载 44 首/);
  assert.doesNotMatch(text, /secret\.mp3|\/home\/user/);
});

test('library search：local/all 合并、分页与 sources/hasLyrics', async () => {
  const calls: string[] = [];
  const tool = createLibraryTool({
    library: fakeSource({
      listLocalTracks: (options) => {
        calls.push(`local:${options.q ?? ''}:${options.limit}`);
        return {
          total: 1,
          items: [localView({ id: 'L1' }, { path: '/home/user/Music/secret.mp3', hasLyrics: true })],
        };
      },
      listDownloadedTracks: (options) => {
        calls.push(`download:${options.q ?? ''}:${options.limit}`);
        return { total: 1, items: [downloadHit()] };
      },
    }),
  });
  const input = tool.inputSchema.parse({ action: 'search', scope: 'all', query: 'Alpha', limit: 10 });
  const output = (await tool.execute(input, { toolCallId: 'c2' })) as {
    items: Array<{ platform: string; sources: string[]; hasLyrics?: boolean }>;
    total: number;
    hasMore: boolean;
  };
  assert.equal(output.items.length, 2);
  assert.equal(output.total, 2);
  assert.equal(output.hasMore, false);
  assert.deepEqual(output.items.map((item) => item.sources), [['download'], ['local']]);
  assert.equal(output.items[1]!.hasLyrics, true);
  assert.deepEqual(calls.sort(), ['download:Alpha:10', 'local:Alpha:10']);
  assert.ok(!JSON.stringify(output).includes('/home/user/Music/secret.mp3'), '工具输出不得带路径');
});

test('library search：无 query 时按 recent 返回，scope=downloads 不查本地', async () => {
  let localCalled = false;
  const tool = createLibraryTool({
    library: fakeSource({
      listLocalTracks: () => {
        localCalled = true;
        return { items: [], total: 0 };
      },
      listDownloadedTracks: () => ({ total: 2, items: [downloadHit(), downloadHit({ id: 'BV2' })] }),
    }),
  });
  const input = tool.inputSchema.parse({ action: 'search', scope: 'downloads', limit: 1, offset: 1 });
  const output = (await tool.execute(input, { toolCallId: 'c3' })) as {
    items: Array<{ id: string }>;
    total: number;
    offset: number;
    hasMore: boolean;
    nextOffset?: number;
  };
  assert.equal(localCalled, false);
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0]!.id, 'BV2');
  assert.equal(output.total, 2);
  assert.equal(output.offset, 1);
  assert.equal(output.hasMore, false);
});

test('library playlist：不带参数列出全部歌单', async () => {
  const tool = createLibraryTool({
    library: fakeSource({
      listPlaylists: () => [playlist(16, '缪斯', 24), playlist(21, '歌单1', 3)],
    }),
  });
  const input = tool.inputSchema.parse({ action: 'playlist' });
  const output = (await tool.execute(input, { toolCallId: 'c4' })) as {
    playlistTotal: number;
    playlists: Array<{ id: number; itemCount: number }>;
    needsChoice: boolean;
  };
  assert.equal(output.playlistTotal, 2);
  assert.equal(output.playlists[1]!.itemCount, 3);
  assert.equal(output.needsChoice, false);
  const text = tool.toModelOutput!({ input, output }).value;
  assert.match(text, /16 缪斯\(24\)/);
});

test('library playlist：同名歌单返回 needsChoice，不猜也不返回曲目', async () => {
  const tool = createLibraryTool({
    library: fakeSource({
      listPlaylists: () => [playlist(16, '缪斯', 24), playlist(22, '缪斯', 3)],
      getPlaylistItems: () => {
        throw new Error('不应自动选歌单');
      },
    }),
  });
  const input = tool.inputSchema.parse({ action: 'playlist', playlistName: '缪斯' });
  const output = (await tool.execute(input, { toolCallId: 'c5' })) as {
    needsChoice: boolean;
    items: unknown[];
    playlists: Array<{ id: number }>;
    playlistTotal: number;
  };
  assert.equal(output.needsChoice, true);
  assert.equal(output.items.length, 0);
  assert.deepEqual(output.playlists.map((p) => p.id), [16, 22]);
  assert.match(tool.toModelOutput!({ input, output }).value, /不要猜/);
});

test('library playlist：唯一精确匹配返回曲目，并修正本地文件可播放状态', async () => {
  const tool = createLibraryTool({
    library: fakeSource({
      listPlaylists: () => [playlist(16, '缪斯', 2)],
      getPlaylist: (id) => (id === 16 ? { ...playlist(16, '缪斯', 2), items: [] } : null),
      getPlaylistItems: () => [
        track({ platform: 'netease-music', id: 'n1', title: 'VIP 歌', playable: false }),
        track({ platform: 'bilibili', id: 'BV1', title: 'B 站歌', playable: true }),
      ],
      findLocalPath: (platform, id) =>
        platform === 'netease-music' && id === 'n1' ? '/home/user/Music/ayaka/n1.mp3' : null,
    }),
  });
  const input = tool.inputSchema.parse({ action: 'playlist', playlistName: '缪斯', limit: 1 });
  const output = (await tool.execute(input, { toolCallId: 'c6' })) as {
    playlist: { id: number; name: string };
    items: Array<{ id: string; playable?: boolean; sources?: string[] }>;
    total: number;
    hasMore: boolean;
    nextOffset?: number;
  };
  assert.equal(output.playlist.id, 16);
  assert.equal(output.total, 2);
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0]!.id, 'n1');
  assert.equal(output.items[0]!.playable, true);
  assert.deepEqual(output.items[0]!.sources, ['download']);
  assert.equal(output.hasMore, true);
  assert.equal(output.nextOffset, 1);
  assert.ok(!JSON.stringify(output).includes('/home/user/Music/ayaka/n1.mp3'));
});

test('library playlist：无匹配返回可读错误', async () => {
  const tool = createLibraryTool({
    library: fakeSource({ listPlaylists: () => [playlist(16, '缪斯', 24)] }),
  });
  const input = tool.inputSchema.parse({ action: 'playlist', playlistName: '不存在' });
  const output = (await tool.execute(input, { toolCallId: 'c7' })) as {
    playlists: unknown[];
    error?: string;
  };
  assert.equal(output.playlists.length, 0);
  assert.match(output.error ?? '', /没有匹配/);
});

test('library recent：返回 playedAt、分页与空 track 过滤', async () => {
  const tool = createLibraryTool({
    library: fakeSource({
      recentHistory: () => [historyRow(trackRow()), historyRow(null)],
      historyCount: () => 1370,
    }),
  });
  const input = tool.inputSchema.parse({ action: 'recent', limit: 1 });
  const output = (await tool.execute(input, { toolCallId: 'c8' })) as {
    items: Array<{ playedAt?: string; platform: string; id: string }>;
    total: number;
    hasMore: boolean;
    nextOffset?: number;
  };
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0]!.platform, 'local');
  assert.match(output.items[0]!.playedAt ?? '', /^2026-12-07T02:24:02/);
  assert.equal(output.total, 1370);
  assert.equal(output.hasMore, true);
  assert.equal(output.nextOffset, 2);
  const text = tool.toModelOutput!({ input, output }).value;
  assert.match(text, /最近播放 1370 条/);
});
