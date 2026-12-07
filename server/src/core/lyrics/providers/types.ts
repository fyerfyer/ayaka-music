import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type {
  LyricsCandidate,
  LyricsCandidateMatch,
  LyricsIdentity,
  LyricsMatchDecision,
  LyricsPlan,
} from '../match/index.js';

/** 单个歌词源最终产出的三轨结果。 */
export interface LyricsSourceResult {
  /** 展示用来源 id：插件 platform / lrcapi / lrclib / cross-source / manual */
  source: string;
  /** provider id；manual 选择时保留原 provider */
  provider: string;
  providerId: string;
  lrc: string;
  tlyric: string | null;
  romalrc: string | null;
  synced: boolean;
  cover: string | null;
  /** 规则诊断分；仅日志/展示，最终选择由 match/engine 的 LLM 排序决定。 */
  score: number;
  confidence: 'high' | 'medium' | 'low';
  matchReason: string | null;
  candidate?: LyricsCandidate;
}

/**
 * 歌词源 adapter：只负责把 identity 翻译成平台查询，并把响应归一成候选。
 * 候选去重、LLM 排序和最终选择统一在 match/engine。
 */
export interface LyricsProvider {
  readonly id: string;
  readonly label: string;
  readonly priority: number;
  isEnabled(): boolean;
  search(
    item: MusicItem,
    identity: LyricsIdentity | null,
    signal?: AbortSignal,
  ): Promise<LyricsCandidate[]>;
  /** 设置页/状态接口用；不实现视为“已启用但未知” */
  probe?(): Promise<{ available: boolean; note?: string }>;
}

export interface LyricsSourceStatus {
  id: string;
  label: string;
  enabled: boolean;
  available: boolean;
  note?: string;
}

export interface LyricsResolveResult {
  result: LyricsSourceResult | null;
  /** 本次使用的身份 plan；LLM 失败/熔断时为 null。 */
  identity?: LyricsPlan | null;
  /** 所有已评分候选（含 rejected），顺序由统一 LLM 排序决定。 */
  candidates?: LyricsCandidateMatch[];
  /** 统一匹配引擎的决定；失败/无匹配时 chosen 为 null。 */
  decision?: LyricsMatchDecision;
  /** 非空表示至少一个源发生了网络/上游错误；全无结果时不应写负缓存。 */
  errors: string[];
  /** 每个源的大致结果，便于日志排查 */
  attempts: Array<{ source: string; ok: boolean; synced?: boolean; score?: number; count?: number; error?: string }>;
  /** 各阶段耗时（毫秒）；只用于日志与设置页诊断。 */
  timings?: {
    directMs: number;
    planMs: number;
    externalMs: number;
    crossMs: number;
    rerankMs?: number;
  };
}

export interface LyricsResolveOptions {
  skipSources?: string[];
  /** 只返回候选/排序决定，不写库（UI 候选选择用）。 */
  collectOnly?: boolean;
  /** 手动搜索/编辑身份时直接使用，跳过 LLM planner。 */
  identity?: LyricsIdentity;
}

export interface LyricsResolver {
  resolve(
    item: MusicItem,
    signal?: AbortSignal,
    options?: LyricsResolveOptions,
  ): Promise<LyricsResolveResult>;
  /** 保存用户手动编辑的身份；测试替身可不实现。 */
  saveManualPlan?(item: MusicItem, identity: LyricsIdentity): void;
  statuses(): Promise<LyricsSourceStatus[]>;
}
