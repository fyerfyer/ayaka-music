import type {
  ArtistItem,
  MediaSource,
  MusicItem,
  PageResult,
  Quality,
  SearchType,
} from '@ayaka-music-pipe/plugin-sdk';

export type { ArtistItem, MediaSource, MusicItem, PageResult, Quality };

/** 与 server PlayerSnapshot 对齐（字段只增不减，前端宽松消费）。 */
export interface PlayerSnapshot {
  state: 'idle' | 'loading' | 'playing' | 'paused' | 'stopped' | 'error';
  track: (Pick<MusicItem, 'platform' | 'id' | 'title' | 'artist' | 'cover' | 'duration' | 'type' | 'extra'> & {
    source: 'local' | 'stream';
  }) | null;
  position: number;
  duration: number | null;
  volume: number;
  error: string | null;
}

export interface QueueEntry {
  uid: string;
  platform: string;
  id: string;
  track?: MusicItem | null;
}

export interface QueueSnapshot {
  mode: 'repeat-all' | 'repeat-one' | 'shuffle';
  currentUid: string | null;
  entries: QueueEntry[];
}

export interface PlaylistRow {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  item_count?: number;
}

export interface DownloadTask {
  id: string;
  platform: string;
  track_id: string;
  quality: string;
  status: 'pending' | 'downloading' | 'postprocessing' | 'done' | 'failed' | 'canceled';
  path: string | null;
  error: string | null;
  progress: number;
  created_at: string;
  updated_at: string;
  track?: MusicItem | null;
  fileExists?: boolean;
  /** 入队幂等结果：active=已有任务在跑；done=文件已存在直接复用。 */
  reused?: 'active' | 'done' | null;
}

export interface LocalTrackView {
  item: MusicItem;
  path: string;
  missing: boolean;
  coverPath: string | null;
  lyricsSource: string | null;
  lyricsSynced: number | null;
  hasLyrics: boolean;
  scannedAt: string;
}

export interface LocalScanState {
  scanId: string;
  status: 'walking' | 'parsing' | 'done' | 'error' | 'canceled';
  total: number;
  processed: number;
  added: number;
  updated: number;
  skipped: number;
  missing: number;
  errors: string[];
  startedAt: number;
  finishedAt: number | null;
}

export interface LocalStats {
  tracks: number;
  albums: number;
  artists: number;
  missing: number;
}

export interface LibraryArtistSummary {
  artist: string;
  trackCount: number;
  albumCount: number;
  cover: string | null;
  duration: number;
}

export interface LyricsBatchItem {
  key: string;
  platform: string;
  id: string;
  title: string;
  artist: string;
  path: string | null;
  status: 'pending' | 'running' | 'matched' | 'skipped' | 'failed';
  source?: string;
  error?: string;
}

export interface LyricsBatchJob {
  id: string;
  scope: 'local' | 'downloads' | 'all';
  status: 'running' | 'done' | 'canceled' | 'failed';
  total: number;
  done: number;
  matched: number;
  skipped: number;
  failed: number;
  current?: string;
  error?: string;
  startedAt: number;
  finishedAt: number | null;
  items: LyricsBatchItem[];
}

export interface LyricLineData {
  /** 毫秒；已应用 offsetMs */
  time: number;
  text: string;
  translation: string | null;
  roman: string | null;
}

export interface LyricCredit {
  role: string;
  value: string;
}

export interface LyricAlignmentMeta {
  model: string;
  device: string;
  computeType: string;
  language: string | null;
  separate: boolean;
  matched: number;
  total: number;
  createdAt: string;
  elapsedMs: number | null;
}

export interface LyricsTranslationMeta {
  model: string;
  promptVersion: number;
  createdAt: string;
  mode?: 'fast' | 'quality';
  elapsedMs?: number;
}

export interface LyricsData {
  lrc: string | null;
  tlyric: string | null;
  romalrc: string | null;
  /** 服务端合并后的展示行（已应用 offsetMs） */
  lines: LyricLineData[];
  /** 无时间轴歌词正文；synced=false 时渲染静态面板 */
  plainLines: string[];
  /** 词曲编等主制作名单（原始 LRC 提取） */
  credits: LyricCredit[];
  synced: boolean;
  source: string;
  aiTranslated: boolean;
  translationMeta: LyricsTranslationMeta | null;
  /** 封面：track.cover 缺失时兜底 */
  cover: string | null;
  /** 时间轴偏移（毫秒，正值=歌词延后） */
  offsetMs: number;
  /** 当前对齐产物元信息；null=未对齐 */
  alignment: LyricAlignmentMeta | null;
  aligned: boolean;
  fromCache: boolean;
  /** 匹配置信度；低置信度不落最终缓存 */
  matchConfidence: 'high' | 'medium' | 'low' | null;
  /** 匹配依据/拒绝原因摘要 */
  matchReason: string | null;
}

/** 候选选择（歌词不对）返回的序列化候选。 */
export interface LyricsCandidateView {
  provider: string;
  providerId: string;
  title: string;
  artists: string[];
  album: string | null;
  duration: number | null;
  score: number;
  accepted: boolean;
  confidence: 'high' | 'medium' | 'low';
  reasons: string[];
  preview: string[];
  /** 本次 LLM 排序的首选 */
  recommended: boolean;
  hasTranslation: boolean;
  hasRoman: boolean;
}

export interface LyricsCandidateDecisionView {
  status: 'llm' | 'direct' | 'fallback' | 'veto' | 'uncertain' | 'failed' | 'empty' | 'no-usable';
  confidence: 'high' | 'medium' | 'low' | null;
  reason?: string;
  provider: string | null;
  providerId: string | null;
  fromCache: boolean;
}

export interface LyricsCandidatesResponse {
  identity: {
    titles: string[];
    artists: string[];
    coverArtist?: string;
    isCover?: boolean;
    confidence: 'high' | 'medium' | 'low';
    reason?: string;
  } | null;
  candidates: LyricsCandidateView[];
  decision: LyricsCandidateDecisionView;
}

/** POST /api/lyrics/web-search：手动网页搜索原曲的原始结果 + AI 提取候选。 */
export interface LyricsWebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface LyricsWebSearchCandidate {
  title: string;
  artists: string[];
  confidence: 'high' | 'medium' | 'low';
  evidenceUrl: string;
  reason?: string;
}

export interface LyricsWebSearchResponse {
  query: string;
  results: LyricsWebSearchResult[];
  candidates: LyricsWebSearchCandidate[];
}

/** GET /api/lyrics 响应：缓存未命中先返回 loading，后台完成经 WS 'lyrics' 事件回推。 */
export type LyricsResponse = LyricsData | { loading: true };

/** WS 'lyrics' 事件负载：服务端后台歌词获取完成（或失败）的回推。 */
export interface LyricsEventPayload {
  platform: string;
  id: string;
  data?: LyricsData;
  error?: string;
}

/** WS 'lyrics-align' 进度事件。 */
export interface LyricsAlignEventPayload {
  platform: string;
  id: string;
  stage: 'audio' | 'separate' | 'transcribe' | 'align' | 'done' | 'error' | string;
  progress: number;
  message?: string;
}

export interface AudioAnalysisStatus {
  /** false = 未启用；true = 环境可用；null/undefined = 尚未探测 */
  available: boolean | null;
  enabled: boolean;
  python: string | null;
  modelDir: string;
  modelReady: boolean;
  error?: string;
}

export interface LyricsAlignStatus {
  /** null = 已启用但 worker 尚未启动（不会为了探测而拉起 Python） */
  available: boolean | null;
  enabled: boolean;
  running: boolean;
  model: string;
  device: string | null;
  computeType: string | null;
  cudaError: string | null;
  separateAvailable: boolean;
  error?: string;
}

export interface DesktopLyricsThemeStatus {
  themePath: string;
  themeExists: boolean;
  configTheme: string | null;
  canApply: boolean;
  customTheme: boolean;
}

export interface DesktopLyricsStatus {
  enabled: boolean;
  mode: string;
  waylyricsRunning: boolean;
  lastError: string | null;
  theme: DesktopLyricsThemeStatus;
}

export interface SecretMeta {
  configured: boolean;
  env: string[];
}

export interface SettingOption {
  value: string;
  label: string;
  description?: string;
}

export interface SettingPreset {
  label: string;
  value: string;
}

export interface SettingFieldView {
  key: string;
  kind: 'string' | 'int' | 'number' | 'bool' | 'enum' | 'path' | 'list';
  label: string;
  description?: string;
  control?: 'text' | 'password' | 'number' | 'switch' | 'select' | 'segmented' | 'path' | 'tags';
  options?: SettingOption[];
  placeholder?: string;
  unit?: string;
  min?: number;
  max?: number;
  zeroOrRange?: { min: number; max: number };
  enums?: string[];
  secret: boolean;
  defaultValue: string;
  test?: string;
  presets?: SettingPreset[];
}

export interface SettingSectionView {
  id?: string;
  title: string;
  description?: string;
  note?: string;
  fields: SettingFieldView[];
}

export interface SettingGroupView {
  id: string;
  label: string;
  description: string;
  icon?: string;
  panel?: string;
  sections: SettingSectionView[];
}

export interface SettingsResponse {
  settings: Record<string, string>;
  secretMeta: Record<string, SecretMeta>;
  configPath: string;
  groups: SettingGroupView[];
}

export interface SettingsTestResponse {
  ok: boolean;
  service: string;
  message: string;
  detail?: string;
}

export interface LyricsSourceStatus {
  id: string;
  label: string;
  enabled: boolean;
  available: boolean;
  note?: string;
}

/** 与 server PluginInfo 对齐（/api/plugins）。 */
export interface PluginInfo {
  platform: string;
  version: string;
  apiVersion: string;
  displayName?: string;
  description?: string;
  enabled: boolean;
  lastError: string | null;
  capabilities?: string[];
  supportedSearchType?: string[];
  subscriptionTarget?: { kind: SubscriptionTargetKind; label?: string };
  source?: 'builtin' | 'package' | 'user';
  configSchema?: Array<{
    key: string;
    label: string;
    type: 'string' | 'boolean' | 'number' | 'password';
    default?: string | boolean | number;
    description?: string;
  }>;
}

export type SubscriptionTargetKind = 'podcast_channel' | 'artist' | 'up' | 'rss';

export interface SubscriptionGroupRow {
  id: number;
  name: string;
  cover: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionView {
  id: number;
  group_id: number | null;
  platform: string;
  kind: SubscriptionTargetKind;
  target_id: string;
  name: string;
  cover: string | null;
  author: string | null;
  description: string | null;
  extra: string | null;
  enabled: number;
  last_checked_at: string | null;
  last_success_at: string | null;
  last_published_at: number | null;
  last_error: string | null;
  error_count: number;
  next_check_at: string | null;
  created_at: string;
  updated_at: string;
  group_name: string | null;
  /** overview 返回时带该来源自己的未读数；普通 CRUD 响应可能缺省。 */
  unreadCount?: number;
}

export interface SubscriptionGroupView {
  id: number;
  name: string;
  cover: string | null;
  description: string | null;
  targets: SubscriptionView[];
  unreadCount: number;
  latestPublishedAt: number | null;
}

export interface SubscriptionOverview {
  groups: SubscriptionGroupView[];
  standalone: SubscriptionView[];
  unreadTotal: number;
}

export interface SubscriptionUpdateView {
  id: number;
  subscription_id: number;
  group_id: number | null;
  platform: string;
  track_id: string;
  published_at: number | null;
  title: string;
  artist: string;
  cover: string | null;
  duration: number | null;
  work_key: string | null;
  duplicate_of: number | null;
  content_kind: 'music' | 'talk' | 'other';
  music_score: number;
  read_at: string | null;
  created_at: string;
  group_name: string | null;
  subscription_name: string;
  track: MusicItem;
  source_count: number;
  alternatives: Array<{
    platform: string;
    subscription_id: number;
    track_id: string;
    title: string;
    read_at: string | null;
  }>;
}

export interface SubscriptionImportTarget {
  platform: string;
  kind: SubscriptionTargetKind;
  id: string;
  name: string;
  cover?: string;
  description?: string;
  author?: string;
  fans?: number;
  worksCount?: number;
  categories?: string[];
  extra?: Record<string, unknown>;
  alreadySubscribed: boolean;
  subscriptionId?: number;
}

export interface DiscoveredChannel {
  platform: string;
  kind: SubscriptionTargetKind;
  targetId: string;
  name: string;
  avatar?: string;
  description?: string;
  author?: string;
  fans?: number;
  worksCount?: number;
  lastPublishedAt?: number;
  musicRatio?: number;
  score: number;
  reasons: string[];
  latest: MusicItem[];
  alreadySubscribed: boolean;
  subscriptionId?: number;
  groupId?: number;
  sourceQuery?: string;
  sourceTag?: string;
  nameMatch?: number;
  channelKind?: 'official' | 'fan' | 'playlist' | 'unknown';
  relation?: 'self' | 'fan' | 'related' | 'unknown';
  role?: 'creator' | 'collection' | 'related';
  ownership?: 'self' | 'fan' | 'unknown';
  llm?: {
    role: 'creator' | 'collection' | 'related';
    ownership: 'self' | 'fan' | 'unknown';
    queryFit: number;
    musicFit: number;
    confidence: number;
    bucket: 'candidate' | 'needs_confirmation' | 'related' | 'reject';
    reason: string;
    model?: string;
    promptVersion?: string;
  };
  ownerName?: string;
  matchedAlias?: string;
  aliases?: string[];
  evidence?: string[];
  matchCount?: number;
  verified?: boolean;
  latestError?: string;
  lowActivity?: boolean;
  semantic?: {
    creator: number;
    content: number;
    target?: number;
    keep: boolean;
    reason?: string;
  };
}

export interface DiscoveryResult {
  candidates: DiscoveredChannel[];
  rejected?: DiscoveredChannel[];
  fuzzy: DiscoveredChannel[];
  explorations: DiscoveredChannel[];
  keywordChannels: DiscoveredChannel[];
  episodeChannels: DiscoveredChannel[];
  queries: string[];
  keywords: string[];
  mode?: 'auto' | 'name' | 'category';
  ambiguous?: boolean;
  correctedQueries?: Array<{ from: string; to: string }>;
  clarification?: string;
  llm?: {
    enabled: boolean;
    planner: boolean;
    ranker: boolean;
    fallback: boolean;
    model?: string;
    plannerMs?: number;
    rankerMs?: number;
    candidates?: number;
    cached?: boolean;
  };
  errors: Record<string, string>;
  notes?: string;
  diagnostics?: {
    searches: number;
    previews: number;
    judged: number;
    judgeTimedOut: boolean;
    blockedPlatforms: string[];
    elapsedMs: number;
    aliasLookups?: number;
    providerAliases?: number;
    episodeSearches?: number;
    episodeMatches?: number;
    queries: { exact: number; alias: number; keyword: number; tag: number };
  };
}

/** POST /api/subscriptions/browse：原始频道 + 单集搜索结果（无 LLM 排序）。 */
export interface SubscriptionBrowseResult {
  query: string;
  expandedQueries: string[];
  channels: ArtistItem[];
  episodes: MusicItem[];
  page: number;
  hasMoreEpisodes: boolean;
  filteredCount: number;
  sourceErrors: Record<string, string>;
  elapsedMs: number;
}

export interface PluginList {
  plugins: PluginInfo[];
  loadErrors: Array<{ file: string; message: string }>;
}

export interface HealthPlugin {
  platform: string;
  displayName?: string;
  status: 'ok' | 'degraded' | 'unavailable';
  lastError?: string;
  health?: {
    ok: boolean;
    message?: string;
    latencyMs?: number;
    details?: Record<string, unknown>;
  };
}

export interface HealthResponse {
  status?: string;
  memory?: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
    arrayBuffers: number;
  };
  plugins?: HealthPlugin[];
  [key: string]: unknown;
}

export interface SourceSearchResult {
  platform: string;
  status: 'ok' | 'error' | 'timeout' | 'skipped';
  items: Array<MusicItem | ArtistItem>;
  isEnd?: boolean;
  error?: string;
  ms: number;
  cached?: boolean;
}

export interface SearchDiagnostics {
  stages: Array<{ stage: string; in: number; out: number; dropped: number; ms: number }>;
  droppedReasons: Record<string, number>;
}

export interface HistoryItem {
  id: number;
  platform: string;
  trackId: string;
  /** ISO 时间（UTC） */
  playedAt: string;
  track: MusicItem | null;
}

export interface SearchAllResponse {
  query: string;
  page: number;
  type: SearchType;
  head: Array<MusicItem | ArtistItem>;
  merged: Array<MusicItem | ArtistItem>;
  music: MusicItem[];
  containers: ArtistItem[];
  sourceCounts: Record<string, number>;
  availableCount: number;
  totalCount: number;
  deadlineExceeded: boolean;
  judgeTimedOut: boolean;
  songVersionJudgeTimedOut: boolean;
  filteredCount: number;
  versionFilteredCount: number;
  searchMs: number;
  cached?: boolean;
  pipeline?: SearchDiagnostics;
  sources: SourceSearchResult[];
}
