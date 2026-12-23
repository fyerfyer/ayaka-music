import type { ArtistItem, MusicItem, Quality, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import { http } from './client';
import type {
  DownloadTask,
  AudioAnalysisStatus,
  DesktopLyricsStatus,
  HealthResponse,
  HistoryItem,
  LyricsAlignStatus,
  LyricsData,
  LyricsResponse,
  LyricsCandidatesResponse,
  LyricsSourceStatus,
  LyricsWebSearchResponse,
  LyricsBatchJob,
  LocalScanState,
  LocalStats,
  LibraryArtistSummary,
  LocalTrackView,
  PlayerSnapshot,
  PlaylistRow,
  PluginList,
  QueueSnapshot,
  SearchAllResponse,
  SettingsResponse,
  SettingsTestResponse,
  SourceSearchResult,
  SubscriptionBrowseResult,
  SubscriptionOverview,
  SubscriptionUpdateView,
  DiscoveryResult,
  SubscriptionGroupRow,
  SubscriptionImportTarget,
  SubscriptionView,
  SubscriptionTargetKind,
} from './types';

export interface ArtistWorksPage {
  isEnd: boolean;
  data: MusicItem[];
  total?: number;
  pageSize?: number;
}

export const api = {
  // 搜索
  search: (query: string, page: number, type: SearchType, platforms?: string[], sort?: string) =>
    http.get<SearchAllResponse>(
      `/api/search?q=${encodeURIComponent(query)}&page=${page}&type=${type}` +
        (platforms && platforms.length > 0 ? `&platforms=${platforms.join(',')}` : '') +
        (sort && sort !== 'relevance' ? `&sort=${sort}` : ''),
    ),
  /** 音源插件列表（搜索页渠道勾选用） */
  /** NDJSON 增量搜索：每个源完成即回调，最后返回排序后的完整结果。 */
  searchStream: async (
    query: string,
    page: number,
    type: SearchType,
    platforms: string[] | undefined,
    onSource: (source: SourceSearchResult) => void,
    signal?: AbortSignal,
    sort?: string,
  ): Promise<SearchAllResponse> => {
    const url =
      `/api/search/stream?q=${encodeURIComponent(query)}&page=${page}&type=${type}` +
      (platforms && platforms.length > 0 ? `&platforms=${platforms.join(',')}` : '') +
      (sort && sort !== 'relevance' ? `&sort=${sort}` : '');
    const res = await fetch(url, { signal });
    if (!res.ok || !res.body) throw new Error(`搜索流 HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let final: SearchAllResponse | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        const event = JSON.parse(line) as
          | { type: 'start' }
          | { type: 'source'; source: SourceSearchResult }
          | { type: 'done'; result: SearchAllResponse }
          | { type: 'error'; error: string };
        if (event.type === 'source') onSource(event.source);
        else if (event.type === 'done') final = event.result;
        else if (event.type === 'error') throw new Error(event.error);
      }
      if (done) break;
    }
    if (!final) throw new Error('搜索流未返回最终结果');
    return final;
  },
  plugins: () => http.get<PluginList>('/api/plugins'),
  /** 粘贴链接解析（BV 号 / 歌单 / 电台）：逐个插件 resolveUrl/importPlaylist */
  importUrl: (url: string) =>
    http.post<{ platform: string; items: MusicItem[] }>('/api/import', { url }),

  // 播放 + 队列
  play: (item: MusicItem) => http.post('/api/player/play', { item }),
  playCollection: (items: MusicItem[], startIndex = 0) =>
    http.post('/api/player/play-collection', { items, startIndex }),
  /** 频道全部作品（插件实现 getAllWorks 时可用），由后端全量取数并直接开始播放。 */
  playChannel: (artist: ArtistItem) => http.post('/api/player/play-channel', { artist }),
  /** 播放整个本地音乐库 / 已下载列表（后端取全量并替换队列，不受当前分页影响）。 */
  playLibrary: (scope: 'local' | 'downloads') =>
    http.post<PlayerSnapshot>('/api/player/play-library', { scope }),
  toggle: () => http.post('/api/player/toggle'),
  next: () => http.post('/api/player/next'),
  prev: () => http.post('/api/player/prev'),
  seek: (position: number) => http.post('/api/player/seek', { position }),
  volume: (volume: number) => http.post('/api/player/volume', { volume }),
  queueAdd: (items: MusicItem[], playNext = false) =>
    http.post('/api/queue/items', { items, playNext }),
  queueRemove: (uid: string) => http.del(`/api/queue/items/${uid}`),
  queueMode: (mode: string) => http.post('/api/queue/mode', { mode }),
  queueClear: () => http.post('/api/queue/clear'),
  queuePlayUid: (uid: string) => http.post(`/api/queue/play/${encodeURIComponent(uid)}`),
  queueMove: (from: number, to: number) =>
    http.post<QueueSnapshot>('/api/queue/move', { from, to }),
  feedback: (item: Pick<MusicItem, 'platform' | 'id'>, signal: 'like' | 'dislike' | 'clear') =>
    http.post<{ sentiment?: number }>('/api/feedback', {
      platform: item.platform,
      id: item.id,
      signal,
    }),
  feedbackList: (limit = 100) =>
    http.get<{ items: Array<{ platform: string; track_id: string; sentiment: number }> }>(
      `/api/feedback?limit=${limit}`,
    ),

  // 歌单
  playlists: () => http.get<{ playlists: PlaylistRow[] }>('/api/playlists'),
  playlist: (id: number) =>
    http.get<PlaylistRow & { tracks: MusicItem[] }>(`/api/playlists/${id}`),
  createPlaylist: (name: string) => http.post<PlaylistRow>('/api/playlists', { name }),
  deletePlaylist: (id: number) => http.del(`/api/playlists/${id}`),
  addToPlaylist: (id: number, items: MusicItem[]) =>
    http.post<{ ok: boolean; inserted: number; tracks: MusicItem[] }>(`/api/playlists/${id}/items`, { items }),
  removeFromPlaylist: (id: number, platform: string, trackId: string) =>
    http.del(`/api/playlists/${id}/items/${encodeURIComponent(platform)}/${encodeURIComponent(trackId)}`),
  removePlaylistItems: (id: number, items: Array<{ platform: string; id: string }>) =>
    http.post<{ ok: boolean; removed: number }>(`/api/playlists/${id}/items/remove`, { items }),
  reorderPlaylist: (id: number, orderedKeys: string[]) =>
    http.put(`/api/playlists/${id}/order`, { keys: orderedKeys }),

  // 歌词
  lyrics: (platform: string, id: string, refresh = false) =>
    http.get<LyricsResponse>(
      `/api/lyrics/${encodeURIComponent(platform)}/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`,
    ),
  lyricsCandidates: (platform: string, id: string, refresh = false) =>
    http.get<LyricsCandidatesResponse>(
      `/api/lyrics/candidates/${encodeURIComponent(platform)}/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`,
    ),
  rematchLyrics: (platform: string, id: string) =>
    http.post<LyricsResponse>('/api/lyrics/rematch', { platform, id }),
  searchLyricsManual: (platform: string, id: string, title: string, artist?: string) =>
    http.post<LyricsCandidatesResponse>('/api/lyrics/search', {
      platform,
      id,
      title,
      ...(artist?.trim() ? { artist: artist.trim() } : {}),
    }),
  searchLyricsWeb: (platform: string, id: string, query?: string) =>
    http.post<LyricsWebSearchResponse>('/api/lyrics/web-search', {
      platform,
      id,
      ...(query?.trim() ? { query: query.trim() } : {}),
    }),
  saveLyricsIdentity: (
    platform: string,
    id: string,
    identity: { titles: string[]; artists: string[]; coverArtist?: string; isCover?: boolean },
  ) =>
    http.post<LyricsResponse>('/api/lyrics/identity', {
      platform,
      id,
      ...identity,
    }),
  selectLyricsCandidate: (platform: string, id: string, provider: string, providerId: string) =>
    http.post<LyricsData>('/api/lyrics/select', { platform, id, provider, providerId }),
  lyricsFeedback: (platform: string, id: string, verdict: 'wrong' | 'correct', provider?: string, providerId?: string) =>
    http.post<{ ok: true }>('/api/lyrics/feedback', {
      platform,
      id,
      verdict,
      ...(provider ? { provider } : {}),
      ...(providerId ? { providerId } : {}),
    }),
  translate: (platform: string, id: string, force = false) =>
    http.post<LyricsData>('/api/lyrics/translate', { platform, id, force }),
  setLyricOffset: (platform: string, id: string, offsetMs: number) =>
    http.post<LyricsData>('/api/lyrics/offset', { platform, id, offsetMs }),
  alignLyrics: (platform: string, id: string) =>
    http.post<{ started: boolean; message?: string }>('/api/lyrics/align', { platform, id }),
  revertLyricsAlign: (platform: string, id: string) =>
    http.del<LyricsData>('/api/lyrics/align', { platform, id }),
  lyricsAlignStatus: () => http.get<LyricsAlignStatus>('/api/lyrics/align/status'),
  lyricsAlignProbe: () => http.post<LyricsAlignStatus>('/api/lyrics/align/probe'),
  lyricsSources: () => http.get<{ sources: LyricsSourceStatus[] }>('/api/lyrics/sources'),
  audioStatus: () => http.get<AudioAnalysisStatus>('/api/audio/status'),
  audioProbe: () => http.post<AudioAnalysisStatus>('/api/audio/probe'),

  // 下载
  downloads: () => http.get<{ tasks: DownloadTask[] }>('/api/downloads'),
  download: (item: MusicItem, quality?: Quality, force = false) =>
    http.post<DownloadTask>('/api/downloads', { item, quality, ...(force ? { force: true } : {}) }),
  /** 批量入队：后端逐条复用单曲幂等入队，单条失败不回滚整批。 */
  downloadBatch: (items: MusicItem[], quality?: Quality, force?: boolean) =>
    http.post<{
      results: Array<{
        platform: string;
        id: string;
        taskId?: string;
        reused?: 'active' | 'done' | null;
        error?: string;
      }>;
      added: number;
      reused: number;
      failed: number;
    }>('/api/downloads/batch', {
      items,
      ...(quality ? { quality } : {}),
      ...(force ? { force: true } : {}),
    }),
  retryDownload: (id: string) => http.post<DownloadTask>(`/api/downloads/${id}/retry`),
  cancelDownload: (id: string) => http.del(`/api/downloads/${id}`),
  revealDownload: (id: string) => http.post<{ ok: boolean }>(`/api/downloads/${id}/reveal`),
  deleteDownloadFile: (id: string) => http.del<{ ok: boolean }>(`/api/downloads/${id}/file`),

  // 本地音乐库
  localRoots: () => http.get<{ roots: Array<{ path: string; exists: boolean }> }>('/api/local/roots'),
  localStats: () => http.get<LocalStats>('/api/local/stats'),
  libraryArtists: (options: { limit?: number; offset?: number; q?: string } = {}) => {
    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 1000));
    params.set('offset', String(options.offset ?? 0));
    if (options.q?.trim()) params.set('q', options.q.trim());
    return http.get<{ items: LibraryArtistSummary[]; total: number }>(`/api/library/artists?${params}`);
  },
  libraryArtistTracks: (artist: string, limit = 5000) => {
    const params = new URLSearchParams({ artist, limit: String(limit) });
    return http.get<{ items: MusicItem[] }>(`/api/library/artists/tracks?${params}`);
  },
  localTracks: (options: { q?: string; artist?: string; sort?: string; limit?: number; offset?: number; includeMissing?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (options.q) params.set('q', options.q);
    if (options.artist) params.set('artist', options.artist);
    params.set('sort', options.sort ?? 'recent');
    params.set('limit', String(options.limit ?? 100));
    params.set('offset', String(options.offset ?? 0));
    if (options.includeMissing) params.set('includeMissing', 'true');
    return http.get<{ items: LocalTrackView[]; total: number }>(`/api/local/tracks?${params}`);
  },
  localScan: () => http.post<{ scanId: string }>('/api/local/scan'),
  localScanStatus: () => http.get<{ scan: LocalScanState | null }>('/api/local/scan'),
  cancelLocalScan: () => http.post<{ canceled: boolean }>('/api/local/scan/cancel'),
  revealLocalTrack: (id: string) =>
    http.post<{ ok: boolean }>(`/api/local/tracks/${encodeURIComponent(id)}/reveal`),
  removeLocalTrack: (id: string, deleteFile = false) =>
    http.del<{ deleted: boolean }>(
      `/api/local/tracks/${encodeURIComponent(id)}?deleteFile=${deleteFile ? 'true' : 'false'}`,
    ),

  // 批量歌词
  startLyricsBatch: (options: {
    scope?: 'local' | 'downloads' | 'all';
    ids?: string[];
    onlyMissing?: boolean;
    refresh?: boolean;
    writeSidecar?: boolean;
  } = {}) => http.post<LyricsBatchJob>('/api/lyrics/batch', options),
  latestLyricsBatch: () => http.get<{ job: LyricsBatchJob | null }>('/api/lyrics/batch/latest'),
  cancelLyricsBatch: (id: string) =>
    http.post<{ canceled: boolean }>(`/api/lyrics/batch/${encodeURIComponent(id)}/cancel`),

  // 设置 + 健康
  settings: () => http.get<SettingsResponse>('/api/settings'),
  putSettings: (settings: Record<string, string>) =>
    http.put<{ ok: boolean; updated: string[] }>('/api/settings', { settings }),
  settingsTest: (service: string) =>
    http.post<SettingsTestResponse>('/api/settings/test', { service }),
  desktopLyricsStatus: () => http.get<DesktopLyricsStatus>('/api/desktop-lyrics/status'),
  desktopLyricsSync: () => http.post<{ ok: boolean }>('/api/desktop-lyrics/sync'),
  desktopLyricsAction: (action: string) =>
    http.post<{ ok: boolean }>('/api/desktop-lyrics/action', { action }),
  desktopLyricsStart: () => http.post<{ ok: boolean; message?: string }>('/api/desktop-lyrics/start'),
  desktopLyricsRestart: () => http.post<{ ok: boolean; message?: string }>('/api/desktop-lyrics/restart'),
  desktopLyricsStop: () => http.post<{ ok: boolean; message?: string }>('/api/desktop-lyrics/stop'),
  desktopLyricsApplyTheme: () =>
    http.post<{
      themeApplied?: boolean;
      restartRequired?: boolean;
      customTheme?: boolean;
      error?: string;
    }>('/api/desktop-lyrics/theme'),
  health: () => http.get<HealthResponse>('/api/health'),
  systemCache: () =>
    http.get<{ lastRunAt: string | null; result: Record<string, { removedFiles: number; removedBytes: number; keptBytes: number }> | null }>(
      '/api/system/cache',
    ),
  pruneSystemCache: () =>
    http.post<{ ok: boolean; snapshot: { lastRunAt: string; result: Record<string, { removedFiles: number; removedBytes: number; keptBytes: number }> } }>(
      '/api/system/cache/prune',
    ),

  // 媒体库
  artistWorks: (artist: ArtistItem, page: number) =>
    http.post<ArtistWorksPage>('/api/artist-works', { artist, page }),
  searchArtistWorks: (artist: ArtistItem, q: string, page: number) =>
    http.post<ArtistWorksPage>('/api/artist-works/search', { artist, q, page }),
  history: (limit = 100) => http.get<{ items: HistoryItem[] }>(`/api/history?limit=${limit}`),
  clearHistory: () => http.del<{ ok: boolean }>('/api/history'),

  // 订阅
  subscriptions: () => http.get<SubscriptionOverview>('/api/subscriptions'),
  subscriptionUpdates: (options: {
    unreadOnly?: boolean;
    groupId?: number;
    subscriptionId?: number;
    limit?: number;
  } = {}) =>
    http.get<{ updates: SubscriptionUpdateView[] }>(
      `/api/subscriptions/updates?limit=${options.limit ?? 100}` +
        (options.unreadOnly ? '&unread=1' : '') +
        (options.groupId ? `&groupId=${options.groupId}` : '') +
        (options.subscriptionId ? `&subscriptionId=${options.subscriptionId}` : ''),
    ),
  addSubscription: (input: {
    platform: string;
    targetId: string;
    kind?: SubscriptionTargetKind;
    name?: string;
    cover?: string;
    author?: string;
    description?: string;
    extra?: Record<string, unknown>;
    groupId?: number;
    groupName?: string;
  }) => http.post<SubscriptionView>('/api/subscriptions', input),
  updateSubscription: (
    id: number,
    input: {
      name?: string;
      cover?: string | null;
      enabled?: boolean;
      groupId?: number | null;
      groupName?: string | null;
    },
  ) => http.patch<SubscriptionView>(`/api/subscriptions/${id}`, input),
  deleteSubscription: (id: number) => http.del<{ ok: boolean }>(`/api/subscriptions/${id}`),
  checkSubscription: (id?: number) =>
    id
      ? http.post<unknown>(`/api/subscriptions/${id}/check`)
      : http.post<{ checked: number; inserted: number; unread: number; errors: number }>(
          '/api/subscriptions/check',
        ),
  markSubscriptionRead: (input: {
    ids?: number[];
    all?: boolean;
    groupId?: number;
    subscriptionId?: number;
  }) => http.post<{ updated: number }>('/api/subscriptions/updates/read', input),
  /** 播客/频道/单集原始搜索（无 LLM 排序），订阅发现页使用。 */
  browseSubscriptions: ({ query, page }: { query: string; page?: number }) =>
    http.post<SubscriptionBrowseResult>('/api/subscriptions/browse', {
      query,
      ...(page ? { page } : {}),
    }),
  discoverSubscriptions: (input: {
    query?: string;
    queries?: string[];
    mode?: 'auto' | 'name' | 'category';
    platforms?: string[];
    limit?: number;
    previewEpisodes?: number;
    tags?: string[];
    keywords?: string[];
    includeTalk?: boolean;
    vocal?: 'female' | 'male' | 'any';
  }) => http.post<DiscoveryResult>('/api/subscriptions/discover', input),
  /** NDJSON 进度流：plan → search → preview → rank → done；最终返回完整 DiscoveryResult。 */
  discoverSubscriptionsStream: async (
    input: {
      query?: string;
      queries?: string[];
      mode?: 'auto' | 'name' | 'category';
      platforms?: string[];
      limit?: number;
      previewEpisodes?: number;
      tags?: string[];
      keywords?: string[];
      includeTalk?: boolean;
      vocal?: 'female' | 'male' | 'any';
    },
    onStage: (event: {
      stage: 'plan' | 'search' | 'preview' | 'rank' | 'done';
      phase?: 'start' | 'done';
      [key: string]: unknown;
    }) => void,
    signal?: AbortSignal,
  ): Promise<DiscoveryResult> => {
    const res = await fetch('/api/subscriptions/discover/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`订阅发现流 HTTP ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let final: DiscoveryResult | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        const event = JSON.parse(line) as
          | ({ type: 'stage' } & {
              stage: 'plan' | 'search' | 'preview' | 'rank' | 'done';
              phase?: 'start' | 'done';
              [key: string]: unknown;
            })
          | { type: 'done'; result: DiscoveryResult }
          | { type: 'error'; error: string };
        if (event.type === 'stage') onStage(event);
        else if (event.type === 'done') final = event.result;
        else if (event.type === 'error') throw new Error(event.error);
      }
      if (done) break;
    }
    if (!final) throw new Error('订阅发现流未返回最终结果');
    return final;
  },
  importableSubscriptions: (platform: string) =>
    http.get<{ targets: SubscriptionImportTarget[] }>(
      `/api/subscriptions/importable?platform=${encodeURIComponent(platform)}`,
    ),
  importSubscriptions: (input: {
    platform: string;
    targets: SubscriptionImportTarget[];
  }) =>
    http.post<{ inserted: number; skipped: number; subscriptions: SubscriptionView[] }>(
      '/api/subscriptions/import',
      input,
    ),
  resolveSubscription: (input: { platform: string; url: string }) =>
    http.post<SubscriptionImportTarget>('/api/subscriptions/resolve', input),
  subscriptionGroups: () => http.get<{ groups: SubscriptionGroupRow[] }>('/api/subscription-groups'),
  createSubscriptionGroup: (input: { name: string; cover?: string; description?: string }) =>
    http.post<SubscriptionGroupRow>('/api/subscription-groups', input),
  updateSubscriptionGroup: (
    id: number,
    input: { name?: string; cover?: string | null; description?: string | null },
  ) => http.patch<SubscriptionGroupRow>(`/api/subscription-groups/${id}`, input),
  deleteSubscriptionGroup: (id: number) =>
    http.del<{ ok: boolean }>(`/api/subscription-groups/${id}`),
  moveSubscriptionToGroup: (subscriptionId: number, groupId: number) =>
    http.post<SubscriptionView>(`/api/subscription-groups/${groupId}/items`, { subscriptionId }),
  detachSubscriptionFromGroup: (groupId: number, subscriptionId: number) =>
    http.del<SubscriptionView>(
      `/api/subscription-groups/${groupId}/items/${subscriptionId}`,
    ),
};

export type { PlayerSnapshot, QueueSnapshot };
