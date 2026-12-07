/**
 * 搜索域公共类型：一次搜索的输入、每个音源的投递结果、聚合后的 typed result。
 *
 * 分层约定：
 * - `SourceSearchResult` 只描述单个音源发生了什么（成功/失败/超时/熔断/缓存）；
 * - `SearchResult` 是聚合出口，`music` / `containers` 分开，消费者不再对
 *   `MusicItem | ArtistItem` 做类型断言；
 * - `merged` 保留原始交错顺序，供 Web 列表渲染；Agent 工具只读 `music`。
 */
import type { ArtistItem, MusicItem, SearchSort, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { PipelineDiagnostics } from './pipeline/index.js';
import type { SearchEntry } from './text/normalize.js';

export type MusicProfile = 'web' | 'agent' | 'alternative' | 'lyrics' | 'podcast';
export type JudgeMode = 'off' | 'budget' | 'sync';

export interface SearchOptions {
  /** head 段条数；0=不裁剪。 */
  limit?: number;
  /** 是否把 head 之后的剩余条目追加到结果尾部。 */
  includeTail?: boolean;
  /** 听书/噪音裁判模式；false 等价于 off。 */
  judge?: JudgeMode | false;
  /** 版本语义裁判模式；false 等价于 off。 */
  songVersionJudge?: JudgeMode | false;
  /** 是否硬过滤伴奏/纯音乐/器乐改编等版本。 */
  filterVersions?: boolean;
  /** 去重来源优先级；缺省按插件注册顺序。 */
  sourcePriority?: string[];
  /** 业务 profile。 */
  profile?: MusicProfile;
  /** lyrics profile 的原曲条目。 */
  seed?: MusicItem;
  /** 平台搜索排序；latest 时插件按发布时间排序/过滤，内核再做新鲜度加分。 */
  sort?: SearchSort;
  /** 发布时间窗（Unix 秒）；只有支持该能力的插件会真正过滤。 */
  publishedAfter?: number;
  publishedBefore?: number;
  /** 跳过所有过滤/排序/去重，返回插件原始条目。 */
  raw?: boolean;
  /** 容器排序策略：raw 只做听书过滤，保留插件/合并顺序（浏览页用）。 */
  containerMode?: 'auto' | 'raw';
  /** 只要单集，不要插件附带频道/补搜请求（订阅发现单集证据）。 */
  episodesOnly?: boolean;
  /** 请求级取消信号。 */
  signal?: AbortSignal;
  /** 每完成一个音源就回调（流式投递）。 */
  onSource?: (result: SourceSearchResult) => void;
}

export interface SourceSearchRequest {
  query: string;
  page: number;
  type: SearchType;
  platforms?: string[];
  deadlineMs: number;
  sort?: SearchSort;
  publishedAfter?: number;
  publishedBefore?: number;
  episodesOnly?: boolean;
  signal?: AbortSignal;
  onSource?: (result: SourceSearchResult) => void;
}

export interface SourceSearchResult {
  platform: string;
  status: 'ok' | 'error' | 'timeout' | 'skipped';
  items: SearchEntry[];
  isEnd?: boolean;
  error?: string;
  /** 本音源本次耗时（含排队/缓存等待）。 */
  ms: number;
  /** 命中源级缓存。 */
  cached?: boolean;
}

export interface SourceCollection {
  query: string;
  page: number;
  type: SearchType;
  sources: SourceSearchResult[];
  entries: SearchEntry[];
  deadlineExceeded: boolean;
  searchMs: number;
}

export interface SearchResult {
  query: string;
  page: number;
  type: SearchType;
  /** 真正的 head（source quota 后）。 */
  head: SearchEntry[];
  /** head + tail；Web 列表按需使用。 */
  merged: SearchEntry[];
  /** 只含音乐条目；Agent 工具直接消费，不再 cast。 */
  music: MusicItem[];
  /** 歌手/播客频道等容器；位置由 profile 决定。 */
  containers: ArtistItem[];
  /** head 段每来源条数；不包含 tail。 */
  sourceCounts: Record<string, number>;
  availableCount: number;
  totalCount: number;
  deadlineExceeded: boolean;
  judgeTimedOut: boolean;
  songVersionJudgeTimedOut: boolean;
  filteredCount: number;
  versionFilteredCount: number;
  searchMs: number;
  /** 命中聚合结果缓存（裁判/管线未重跑）。 */
  cached?: boolean;
  pipeline?: PipelineDiagnostics;
  /** 每个音源的投递结果（含错误/超时/缓存/熔断）。 */
  sources: SourceSearchResult[];
}

/** 兼容旧名；新代码优先用 SearchResult。 */
export type SearchAllResponse = SearchResult;
