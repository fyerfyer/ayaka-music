/**
 * library：只读查询用户个人音乐库（本地音乐 / 已下载 / 歌单 / 播放历史 / 订阅概况）。
 * 一个工具按 action 区分，避免把本地库、下载、歌单、历史拆成四五个近似工具。
 */
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type {
  DownloadedTrackHit,
  HistoryRow,
  LocalTrackView,
  PlaylistRow,
  TrackRow,
} from '../../library/index.js';
import type { ToolSpec } from './spec.js';
import { createTool } from './spec.js';
import {
  STATE_TOOL_CACHE_TTL_MS,
  formatUnixDate,
  slimMusicItem,
  slimMusicItemSchema,
  toolError,
  type SlimMusicItem,
} from './shared.js';

export type LibraryScope = 'local' | 'downloads' | 'all';
export type LibrarySort = 'recent' | 'title' | 'artist';
export type LibrarySource = 'local' | 'download';

export interface LibrarySubscriptionStats {
  groups: number;
  sources: number;
  unread: number;
}

/** 工具只依赖这些 Library 能力；单测可以注入内存替身。 */
export interface LibraryToolSource {
  localStats(): { tracks: number; albums: number; artists: number; missing: number };
  listLocalTracks(options: {
    q?: string;
    artist?: string;
    sort?: LibrarySort;
    limit?: number;
    offset?: number;
  }): { items: LocalTrackView[]; total: number };
  listDownloadedTracks(options: {
    q?: string;
    artist?: string;
    sort?: LibrarySort;
    limit?: number;
    offset?: number;
  }): { items: DownloadedTrackHit[]; total: number };
  listPlaylists(): PlaylistRow[];
  getPlaylist(id: number): (PlaylistRow & { items: unknown[] }) | null;
  getPlaylistItems(id: number): MusicItem[];
  recentHistory(limit?: number, offset?: number): HistoryRow[];
  historyCount(): number;
  findLocalPath(platform: string, id: string): string | null;
}

export interface LibraryToolDeps {
  library: LibraryToolSource;
  subscriptionStats?: () => LibrarySubscriptionStats;
}

interface PlaylistSummary {
  id: number;
  name: string;
  itemCount: number;
}

interface LibraryItem extends SlimMusicItem {
  sources?: LibrarySource[];
  hasLyrics?: boolean;
  addedAt?: string;
  playedAt?: string;
}

interface OverviewOutput {
  action: 'overview';
  local: { tracks: number; albums: number; artists: number; missing: number };
  downloads: { tracks: number };
  playlistTotal: number;
  playlists: PlaylistSummary[];
  subscriptions?: LibrarySubscriptionStats;
  error?: string;
}

interface SearchOutput {
  action: 'search';
  scope: LibraryScope;
  query?: string;
  artist?: string;
  items: LibraryItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset?: number;
  error?: string;
}

interface PlaylistOutput {
  action: 'playlist';
  playlist?: PlaylistSummary;
  playlists: PlaylistSummary[];
  playlistTotal: number;
  needsChoice: boolean;
  items: LibraryItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset?: number;
  error?: string;
}

interface RecentOutput {
  action: 'recent';
  items: LibraryItem[];
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  nextOffset?: number;
  error?: string;
}

export type LibraryToolOutput = OverviewOutput | SearchOutput | PlaylistOutput | RecentOutput;

const inputSchema = z.object({
  action: z.enum(['overview', 'search', 'playlist', 'recent']).default('overview'),
  scope: z.enum(['local', 'downloads', 'all']).default('all'),
  query: z.string().trim().min(1).max(200).optional(),
  artist: z.string().trim().min(1).max(120).optional(),
  sort: z.enum(['recent', 'title', 'artist']).default('recent'),
  playlistId: z.number().int().positive().optional(),
  playlistName: z.string().trim().min(1).max(120).optional(),
  limit: z.number().int().min(1).max(50).default(20),
  offset: z.number().int().min(0).default(0),
});

const playlistSummarySchema = z.object({
  id: z.number(),
  name: z.string(),
  itemCount: z.number(),
});

const libraryItemSchema = slimMusicItemSchema.extend({
  sources: z.array(z.enum(['local', 'download'])).optional(),
  hasLyrics: z.boolean().optional(),
  addedAt: z.string().optional(),
  playedAt: z.string().optional(),
});

const outputSchema = z.object({
  action: z.enum(['overview', 'search', 'playlist', 'recent']),
  local: z
    .object({
      tracks: z.number(),
      albums: z.number(),
      artists: z.number(),
      missing: z.number(),
    })
    .optional(),
  downloads: z.object({ tracks: z.number() }).optional(),
  playlistTotal: z.number().optional(),
  playlists: z.array(playlistSummarySchema).optional(),
  subscriptions: z
    .object({ groups: z.number(), sources: z.number(), unread: z.number() })
    .optional(),
  scope: z.enum(['local', 'downloads', 'all']).optional(),
  query: z.string().optional(),
  artist: z.string().optional(),
  playlist: playlistSummarySchema.optional(),
  needsChoice: z.boolean().optional(),
  items: z.array(libraryItemSchema).optional(),
  total: z.number().optional(),
  offset: z.number().optional(),
  limit: z.number().optional(),
  hasMore: z.boolean().optional(),
  nextOffset: z.number().optional(),
  error: z.string().optional(),
});

function toPlaylistSummary(row: PlaylistRow, itemCount?: number): PlaylistSummary {
  return {
    id: row.id,
    name: row.name,
    itemCount: itemCount ?? row.item_count ?? 0,
  };
}

function toLocalItem(view: LocalTrackView): LibraryItem {
  return {
    ...slimMusicItem({ ...view.item, playable: true }),
    sources: ['local'],
    hasLyrics: view.hasLyrics,
    addedAt: view.addedAt,
  };
}

function toDownloadedItem(hit: DownloadedTrackHit): LibraryItem {
  return {
    ...slimMusicItem(hit.item),
    sources: ['download'],
    hasLyrics: hit.hasLyrics,
    addedAt: hit.downloadedAt,
  };
}

function toPlaylistItem(item: MusicItem, deps: LibraryToolDeps): LibraryItem {
  const localPath = deps.library.findLocalPath(item.platform, item.id);
  const sources: LibrarySource[] = localPath
    ? [item.platform === 'local' ? 'local' : 'download']
    : [];
  return {
    ...slimMusicItem({
      ...item,
      ...(item.playable === false && localPath ? { playable: true } : {}),
    }),
    ...(sources.length > 0 ? { sources } : {}),
  };
}

function historyTrackToItem(track: TrackRow): MusicItem {
  let extra: Record<string, unknown> | undefined;
  if (track.extra) {
    try {
      const parsed = JSON.parse(track.extra) as unknown;
      if (parsed && typeof parsed === 'object') extra = parsed as Record<string, unknown>;
    } catch {
      // 坏 JSON 不阻塞历史查询
    }
  }
  return {
    platform: track.platform,
    id: track.id,
    title: track.title,
    artist: track.artist,
    ...(track.album ? { album: track.album } : {}),
    ...(track.cover ? { cover: track.cover } : {}),
    ...(track.duration !== null ? { duration: track.duration } : {}),
    ...(track.type ? { type: track.type } : {}),
    ...(track.playable !== null ? { playable: track.playable === 1 } : {}),
    ...(extra ? { extra } : {}),
  };
}

function toRecentItem(row: HistoryRow, deps: LibraryToolDeps): LibraryItem | null {
  if (!row.track) return null;
  const item = historyTrackToItem(row.track);
  const localPath = deps.library.findLocalPath(row.platform, row.track_id);
  const sources: LibrarySource[] = localPath
    ? [row.platform === 'local' ? 'local' : 'download']
    : [];
  const playedAt = row.played_at.includes('T')
    ? new Date(row.played_at).toISOString()
    : new Date(`${row.played_at.replace(' ', 'T')}Z`).toISOString();
  return {
    ...slimMusicItem({
      ...item,
      ...(item.playable === false && localPath ? { playable: true } : {}),
    }),
    ...(sources.length > 0 ? { sources } : {}),
    playedAt,
  };
}

function compareItems(a: LibraryItem, b: LibraryItem, sort: LibrarySort): number {
  if (sort === 'title') {
    return a.title.localeCompare(b.title) || a.artist.localeCompare(b.artist);
  }
  if (sort === 'artist') {
    return a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
  }
  return (
    (b.addedAt ?? '').localeCompare(a.addedAt ?? '') ||
    a.title.localeCompare(b.title)
  );
}

function mergeItems(
  local: LibraryItem[],
  downloads: LibraryItem[],
  sort: LibrarySort,
): LibraryItem[] {
  const byKey = new Map<string, LibraryItem>();
  for (const item of [...local, ...downloads]) {
    const key = `${item.platform}:${item.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      continue;
    }
    existing.sources = [
      ...new Set([...(existing.sources ?? []), ...(item.sources ?? [])]),
    ] as LibrarySource[];
    if (item.hasLyrics) existing.hasLyrics = true;
    if (item.playable !== undefined) existing.playable = item.playable;
    if (!existing.addedAt || (item.addedAt && item.addedAt > existing.addedAt)) {
      existing.addedAt = item.addedAt;
    }
  }
  return [...byKey.values()].sort((a, b) => compareItems(a, b, sort));
}

function searchOutput(
  input: z.infer<typeof inputSchema>,
  deps: LibraryToolDeps,
): SearchOutput {
  const fetchLimit = Math.min(5000, input.offset + input.limit);
  const options = {
    ...(input.query ? { q: input.query } : {}),
    ...(input.artist ? { artist: input.artist } : {}),
    sort: input.sort,
    limit: fetchLimit,
    offset: 0,
  } as const;
  const local =
    input.scope === 'downloads'
      ? null
      : deps.library.listLocalTracks(options);
  const downloads =
    input.scope === 'local'
      ? null
      : deps.library.listDownloadedTracks(options);
  const localItems = local?.items.map(toLocalItem) ?? [];
  const downloadItems = downloads?.items.map(toDownloadedItem) ?? [];
  const all = mergeItems(localItems, downloadItems, input.sort);
  const items = all.slice(input.offset, input.offset + input.limit);
  const total = (local?.total ?? 0) + (downloads?.total ?? 0);
  const hasMore = input.offset + items.length < total;
  return {
    action: 'search',
    scope: input.scope,
    ...(input.query ? { query: input.query } : {}),
    ...(input.artist ? { artist: input.artist } : {}),
    items,
    total,
    offset: input.offset,
    limit: input.limit,
    hasMore,
    ...(hasMore ? { nextOffset: input.offset + items.length } : {}),
  };
}

function playlistListOutput(
  playlists: PlaylistSummary[],
  input: z.infer<typeof inputSchema>,
  options: { needsChoice: boolean; error?: string } = { needsChoice: false },
): PlaylistOutput {
  return {
    action: 'playlist',
    playlists,
    playlistTotal: playlists.length,
    needsChoice: options.needsChoice,
    items: [],
    total: 0,
    offset: input.offset,
    limit: input.limit,
    hasMore: false,
    ...(options.error ? { error: options.error } : {}),
  };
}

function playlistOutput(
  input: z.infer<typeof inputSchema>,
  deps: LibraryToolDeps,
): PlaylistOutput {
  const all = deps.library.listPlaylists();
  if (input.playlistId !== undefined) {
    const playlist = deps.library.getPlaylist(input.playlistId);
    if (!playlist) {
      return playlistListOutput([], input, { needsChoice: false, error: `歌单不存在: ${input.playlistId}` });
    }
    const items = deps.library.getPlaylistItems(input.playlistId);
    return resolvedPlaylistOutput(playlist, items, input, deps);
  }

  if (!input.playlistName) {
    return playlistListOutput(all.map((row) => toPlaylistSummary(row)), input);
  }

  const target = input.playlistName.toLocaleLowerCase();
  const exact = all.filter((row) => row.name.trim().toLocaleLowerCase() === target);
  const matches = exact.length > 0
    ? exact
    : all.filter((row) => row.name.toLocaleLowerCase().includes(target));
  if (exact.length === 1) {
    const playlist = exact[0]!;
    const items = deps.library.getPlaylistItems(playlist.id);
    return resolvedPlaylistOutput(playlist, items, input, deps);
  }
  if (matches.length > 0) {
    return playlistListOutput(
      matches.map((row) => toPlaylistSummary(row)),
      input,
      { needsChoice: true },
    );
  }
  return playlistListOutput([], input, {
    needsChoice: false,
    error: `没有匹配「${input.playlistName}」的歌单；不带 playlistName 可列出全部歌单`,
  });
}

function resolvedPlaylistOutput(
  playlist: PlaylistRow,
  allItems: MusicItem[],
  input: z.infer<typeof inputSchema>,
  deps: LibraryToolDeps,
): PlaylistOutput {
  const items = allItems
    .slice(input.offset, input.offset + input.limit)
    .map((item) => toPlaylistItem(item, deps));
  const total = allItems.length;
  const hasMore = input.offset + items.length < total;
  return {
    action: 'playlist',
    playlist: toPlaylistSummary(playlist, total),
    playlists: [],
    playlistTotal: 1,
    needsChoice: false,
    items,
    total,
    offset: input.offset,
    limit: input.limit,
    hasMore,
    ...(hasMore ? { nextOffset: input.offset + items.length } : {}),
  };
}

function recentOutput(
  input: z.infer<typeof inputSchema>,
  deps: LibraryToolDeps,
): RecentOutput {
  const rows = deps.library.recentHistory(input.limit, input.offset);
  const items = rows
    .map((row) => toRecentItem(row, deps))
    .filter((item): item is LibraryItem => item !== null);
  const total = deps.library.historyCount();
  const nextOffset = input.offset + rows.length;
  const hasMore = nextOffset < total;
  return {
    action: 'recent',
    items,
    total,
    offset: input.offset,
    limit: input.limit,
    hasMore,
    ...(hasMore ? { nextOffset } : {}),
  };
}

function overviewOutput(
  deps: LibraryToolDeps,
): OverviewOutput {
  const local = deps.library.localStats();
  const downloads = deps.library.listDownloadedTracks({ limit: 1 }).total;
  const playlists = deps.library.listPlaylists();
  return {
    action: 'overview',
    local,
    downloads: { tracks: downloads },
    playlistTotal: playlists.length,
    playlists: playlists.slice(0, 10).map((row) => toPlaylistSummary(row)),
    ...(deps.subscriptionStats ? { subscriptions: deps.subscriptionStats() } : {}),
  };
}

function formatPlayedAt(value: string | undefined): string {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return value;
  }
}

function formatLibraryItem(item: LibraryItem, index: number): string {
  const tags = [
    item.sources?.includes('local') ? '本地' : '',
    item.sources?.includes('download') ? '已下载' : '',
    item.hasLyrics ? '有歌词' : '',
    item.playable === false ? '不可播放' : '',
  ].filter(Boolean);
  const date = item.playedAt
    ? `（${formatPlayedAt(item.playedAt)}）`
    : formatUnixDate(item.publishedAt)
      ? `（${formatUnixDate(item.publishedAt)}）`
      : '';
  return `${index + 1}. [${item.platform}/${item.id}] ${item.title} — ${item.artist}${date}${tags.length > 0 ? ` [${tags.join('/')}]` : ''}`;
}

function formatPlaylistList(playlists: PlaylistSummary[], max = 20): string {
  const shown = playlists
    .slice(0, max)
    .map((playlist) => `${playlist.id} ${playlist.name}(${playlist.itemCount})`)
    .join('、');
  return playlists.length > max ? `${shown}…等 ${playlists.length} 个` : shown;
}

function toModelText(output: LibraryToolOutput): string {
  if (output.action === 'overview') {
    const playlistNames = formatPlaylistList(output.playlists);
    return [
      `个人库概况：本地 ${output.local.tracks} 首 / ${output.local.albums} 专辑 / ${output.local.artists} 歌手（缺失 ${output.local.missing}）；已下载 ${output.downloads.tracks} 首；歌单 ${output.playlistTotal} 个${playlistNames ? `：${playlistNames}` : ''}。`,
      output.subscriptions
        ? `订阅：${output.subscriptions.groups} 个人物组 / ${output.subscriptions.sources} 个来源 / ${output.subscriptions.unread} 条未读。详细来源用 subscriptions 工具。`
        : '',
      output.error ? `错误：${output.error}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (output.action === 'search') {
    const range =
      output.items.length > 0
        ? `，显示 ${output.offset + 1}–${output.offset + output.items.length}：`
        : '，没有匹配条目。';
    const header = `个人库搜索（scope=${output.scope}${output.query ? `，q=${output.query}` : ''}${output.artist ? `，artist=${output.artist}` : ''}）共 ${output.total} 条${range}`;
    return [header, ...output.items.map(formatLibraryItem), output.hasMore ? `还有更多；用 offset=${output.nextOffset ?? output.offset + output.items.length} 继续。` : '', output.error ? `错误：${output.error}` : '']
      .filter(Boolean)
      .join('\n');
  }
  if (output.action === 'playlist') {
    if (output.playlist) {
      const range =
        output.items.length > 0
          ? `，显示 ${output.offset + 1}–${output.offset + output.items.length}：`
          : '，歌单为空。';
      return [
        `歌单「${output.playlist.name}」(id=${output.playlist.id}) 共 ${output.total} 首${range}`,
        ...output.items.map(formatLibraryItem),
        output.hasMore ? `还有更多；用 offset=${output.nextOffset ?? output.offset + output.items.length} 继续。` : '',
        output.error ? `错误：${output.error}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
    if (output.needsChoice) {
      return `找到 ${output.playlistTotal} 个名字匹配的歌单：${formatPlaylistList(output.playlists)}。请让用户选择，或带 playlistId 重试；不要猜。`;
    }
    return `歌单 ${output.playlistTotal} 个：${formatPlaylistList(output.playlists)}${output.error ? `\n错误：${output.error}` : ''}`;
  }
  const range =
    output.items.length > 0
      ? `，显示 ${output.offset + 1}–${output.offset + output.items.length}：`
      : '，没有可显示的记录。';
  const header = `最近播放 ${output.total} 条${range}`;
  return [header, ...output.items.map(formatLibraryItem), output.hasMore ? `还有更多；用 offset=${output.nextOffset ?? output.offset + output.items.length} 继续。` : '']
    .filter(Boolean)
    .join('\n');
}

function summarize(output: LibraryToolOutput): string {
  if (output.action === 'overview') {
    return `个人库：本地 ${output.local.tracks} 首 / 已下载 ${output.downloads.tracks} 首 / 歌单 ${output.playlistTotal} 个`;
  }
  if (output.action === 'search') return `个人库搜索 ${output.total} 条（${output.scope}）`;
  if (output.action === 'playlist') {
    return output.playlist
      ? `歌单「${output.playlist.name}」${output.total} 首`
      : `歌单匹配 ${output.playlistTotal} 个`;
  }
  return `最近播放 ${output.total} 条`;
}

export function createLibraryTool(deps: LibraryToolDeps): ToolSpec {
  return createTool({
    id: 'library',
    description:
      '只读查询用户个人音乐库：本地音乐、已下载曲目、歌单内容、最近播放和订阅概况。' +
      'action=overview 返回本地/下载/歌单/订阅统计，适合先摸底；不返回文件路径。' +
      'action=search 用 scope=local|downloads|all 搜标题/艺术家/专辑，q/artist 可组合，sort=recent|title|artist，limit 默认 20（最大 50），用 offset 翻页；无 q 时按 sort 返回最近加入/下载。' +
      'action=playlist 不带参数列出全部歌单；playlistId 精确查看；playlistName 先精确后模糊匹配，多个匹配时返回 needsChoice 列表让用户选择，不猜。' +
      'action=recent 返回最近播放历史（默认 20 条），比 taste_profile 的聚合摘要更原始。' +
      '返回的 platform/id 是真实条目，可直接用于播放/入队/下载/加歌单；不要用它搜全网新歌（用 search_music/collect_tracks）。' +
      '只读，不返回磁盘路径、cookie 或完整历史。',
    inputSchema,
    outputSchema,
    timeoutMs: 10_000,
    cacheTtlMs: STATE_TOOL_CACHE_TTL_MS,
    maxOutputBytes: 8 * 1024,
    execute: async (input): Promise<LibraryToolOutput> => {
      try {
        if (input.action === 'overview') return overviewOutput(deps);
        if (input.action === 'search') return searchOutput(input, deps);
        if (input.action === 'playlist') return playlistOutput(input, deps);
        return recentOutput(input, deps);
      } catch (err) {
        return {
          action: input.action,
          ...(input.action === 'overview'
            ? {
                local: { tracks: 0, albums: 0, artists: 0, missing: 0 },
                downloads: { tracks: 0 },
                playlistTotal: 0,
                playlists: [],
              }
            : input.action === 'search'
              ? {
                  scope: input.scope,
                  items: [],
                  total: 0,
                  offset: input.offset,
                  limit: input.limit,
                  hasMore: false,
                }
              : input.action === 'playlist'
                ? {
                    playlists: [],
                    playlistTotal: 0,
                    needsChoice: false,
                    items: [],
                    total: 0,
                    offset: input.offset,
                    limit: input.limit,
                    hasMore: false,
                  }
                : {
                    items: [],
                    total: 0,
                    offset: input.offset,
                    limit: input.limit,
                    hasMore: false,
                  }),
          ...toolError(err),
        } as LibraryToolOutput;
      }
    },
    toModelOutput: ({ output }) => ({ type: 'text', value: toModelText(output) }),
    summarize,
  });
}
