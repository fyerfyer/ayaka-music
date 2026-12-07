import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

/** 跨源统一曲目索引行，(platform, id) 为主键。 */
export interface TrackRow {
  platform: string;
  id: string;
  title: string;
  artist: string;
  album: string | null;
  cover: string | null;
  duration: number | null;
  type: 'music' | 'podcast' | null;
  playable: number | null;
  extra: string | null;
  created_at: string;
  updated_at: string;
}

export interface PlaylistRow {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  item_count?: number;
}

export interface PlaylistItemRow {
  playlist_id: number;
  platform: string;
  id: string;
  position: number;
  added_at: string;
  track?: TrackRow;
}

export type DownloadStatus =
  | 'pending'
  | 'downloading'
  | 'postprocessing'
  | 'done'
  | 'failed'
  | 'canceled';

export interface DownloadRow {
  id: string;
  platform: string;
  track_id: string;
  quality: string;
  status: DownloadStatus;
  path: string | null;
  error: string | null;
  progress: number;
  created_at: string;
  updated_at: string;
}

export interface LocalFileRow {
  id: string;
  path: string;
  track_id: string;
  size: number;
  mtime_ms: number;
  missing: number;
  cover_path: string | null;
  lyrics_path: string | null;
  /** 本地文件内嵌身份线索（JSON）；只给服务端歌词识别用，不进 API/WS */
  embedded_json: string | null;
  /** 是否已读取过 comments/163 key；0 的旧索引会被重新扫描一次 */
  metadata_scanned: number;
  scanned_at: string;
  created_at: string;
  updated_at: string;
}

export interface LocalTrackView {
  item: MusicItem;
  path: string;
  missing: boolean;
  coverPath: string | null;
  lyricsSource: string | null;
  lyricsSynced: number | null;
  hasLyrics: boolean;
  /** 文件首次进入本地索引的时间（local_files.created_at），用于“最近加入”排序。 */
  addedAt: string;
  scannedAt: string;
}

/** 已下载曲目视图：同一曲目只保留最新且文件存在的 done 行。 */
export interface DownloadedTrackHit {
  item: MusicItem;
  downloadedAt: string;
  hasLyrics: boolean;
}

export interface LibraryArtistSummary {
  artist: string;
  trackCount: number;
  albumCount: number;
  cover: string | null;
  /** 该艺术家曲目总时长（秒），用于卡片展示。 */
  duration: number;
}

export interface HistoryRow {
  id: number;
  platform: string;
  track_id: string;
  played_at: string;
  track: TrackRow | null;
}

export interface TrackFeedbackRow {
  platform: string;
  track_id: string;
  sentiment: number;
  source: string;
  created_at: string;
  updated_at: string;
}

export interface InteractionEventRow {
  id: number;
  run_id: string | null;
  platform: string;
  track_id: string;
  event: string;
  value: number | null;
  context_json: string | null;
  created_at: string;
}

/** 歌词缓存行：三轨分开存储，可分别开关。 */
export interface LyricRow {
  platform: string;
  id: string;
  lrc: string | null;
  tlyric: string | null;
  romalrc: string | null;
  source: string | null;
  /** 1 = 有可用时间轴；0 = 纯文本歌词/负缓存 */
  synced: number;
  ai_translated: number;
  /** 时间轴偏移（毫秒，正值=歌词延后）：手动微调值；对齐产物本身是绝对时间轴 */
  offset_ms: number;
  /** 写入该缓存时的歌词匹配器版本；小于当前版本时自动重取 */
  match_version: number;
  /** AI 翻译元信息 JSON（model / promptVersion / createdAt） */
  translation_meta: string | null;
  /** 本次匹配置信度（high/medium/low）；手动选择为 high */
  match_confidence: string | null;
  /** 匹配依据/拒绝原因摘要 */
  match_reason: string | null;
  /** 最终选中候选的元数据 JSON */
  candidate_json: string | null;
  created_at: string;
  updated_at: string;
}

/** 本地音频画像缓存行（profile_json 不含 embedding，embedding 单独 BLOB）。 */
export interface AudioProfileRow {
  platform: string;
  id: string;
  profile_json: string;
  embedding: Buffer | null;
  audio_hash: string | null;
  model_version: string;
  clip_seconds: number | null;
  analyzed_at: string;
}

/** 歌词身份/查询计划缓存：按曲目主键 + metadata hash 保存，元数据变化自动失效。 */
export interface LyricsMatchRow {
  platform: string;
  id: string;
  metadata_hash: string;
  plan_json: string;
  updated_at: string;
}

/** 自动对齐产物：与原始 lyrics 分开存储，可删除还原。 */
export interface LyricAlignmentRow {
  platform: string;
  id: string;
  lrc: string;
  tlyric: string | null;
  romalrc: string | null;
  model: string;
  device: string;
  compute_type: string;
  language: string | null;
  separate: number;
  matched: number;
  total: number;
  anchors_json: string;
  /** 与原始 LRC 行序一一对应的新时间（秒），AI 补翻按行号映射用 */
  line_times_json: string;
  slope: number;
  intercept: number;
  audio_source: string | null;
  elapsed_ms: number | null;
  algorithm_version: number;
  created_at: string;
  updated_at: string;
}
