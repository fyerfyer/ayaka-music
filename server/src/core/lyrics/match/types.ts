import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

/** 平台无关的歌曲身份；LLM 只产出这一份，各歌词源 adapter 自己翻译成查询参数。 */
export interface LyricsIdentity {
  /** 主标题 + 别名（中日英/罗马字）；第一个是首选标题。 */
  titles: string[];
  /** 原唱/原作者 + 别名；翻唱时不要放翻唱者。 */
  artists: string[];
  /** 本视频的翻唱者；仅用于可选查询，不参与原曲身份主判断。 */
  coverArtist?: string;
  isCover?: boolean;
  confidence: 'high' | 'medium' | 'low';
  reason?: string;
}

/** 落库/缓存的 plan：identity + 来源与版本。 */
export interface LyricsPlan extends LyricsIdentity {
  version: number;
  origin: 'llm' | 'tags' | 'manual';
  source: 'llm' | 'tags' | 'manual' | 'cache';
  reasons: string[];
}

/**
 * 所有歌词源归一后的候选。provider 只负责把自家响应映射到这里；
 * 是否保留由 match/engine 的硬过滤决定，最终排序/选择由 LLM 完成。
 */
export interface LyricsCandidate {
  /** direct / lrcapi / lrclib / cross-source */
  provider: string;
  /** provider 内的稳定 id（LrcApi id、LRCLIB id、netease platform:id 等） */
  providerId: string;
  title: string;
  artists: string[];
  album?: string;
  duration?: number;
  lrc?: string;
  tlyric?: string | null;
  romalrc?: string | null;
  cover?: string | null;
  synced?: boolean;
  /** 搜索阶段没带歌词的源（如网易云跨源）用它按需取词。 */
  load?: (signal?: AbortSignal) => Promise<LyricsCandidate | null>;
}

export interface CandidateSignals {
  title: number;
  artist: number;
  duration: number;
  album: number;
  script: number;
  version: number;
}

export interface CandidateEvaluation {
  accepted: boolean;
  /** 标题不相关/版本硬拒绝等不可进入 LLM 的候选；其余 accepted=false 仍可送 LLM 判断 */
  hardRejected?: boolean;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  signals: CandidateSignals;
  reasons: string[];
}

/** 候选 + 规则诊断信号；规则分只用于展示/兜底，不参与最终排序。 */
export interface LyricsCandidateMatch {
  candidate: LyricsCandidate;
  evaluation: CandidateEvaluation;
}

/** LLM 统一排序的结果状态。 */
export type LyricsMatchStatus =
  | 'llm'
  | 'direct'
  | 'fallback'
  | 'veto'
  | 'uncertain'
  | 'failed'
  | 'empty'
  | 'no-usable';

/** 一次候选匹配的最终决定；自动匹配和候选弹窗共用。 */
export interface LyricsMatchDecision {
  status: LyricsMatchStatus;
  /** 仅 status=llm 时非空 */
  chosen: LyricsCandidateMatch | null;
  /** 完整候选顺序：LLM 排序优先；失败时按规则分展示兜底 */
  ranked: LyricsCandidateMatch[];
  /** LLM 给出的选择依据 */
  reason?: string;
  /** LLM 对 chosen 的置信度 */
  confidence: 'high' | 'medium' | 'low' | null;
  /** 是否命中 LLM 排序缓存 */
  fromCache: boolean;
  /** 加载/复核耗时 */
  elapsedMs: number;
  /** 送入 LLM 的候选数 */
  considered: number;
}

/** 用于构造 direct 候选/测试的临时身份；不是平台无关 plan 的一部分。 */
export type LyricsIdentityMode = 'llm' | 'tags';

export function identityFromItem(item: MusicItem): LyricsIdentity {
  return {
    titles: [item.title],
    artists: item.artist ? [item.artist] : [],
    confidence: 'high',
    reason: 'source item',
  };
}
