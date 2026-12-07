import type {
  LyricsCandidateMatch,
  LyricsMatchDecision,
  LyricsPlan,
} from '../match/index.js';

/** 候选选择 UI 的序列化形态；不返回完整 LRC，只给预览。 */
export interface LyricsCandidateView {
  provider: string;
  providerId: string;
  title: string;
  artists: string[];
  album: string | null;
  duration: number | null;
  /** 规则评分，仅展示/兜底；最终顺序以 LLM 为准 */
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

/** 候选列表顶部的 LLM 排序摘要。 */
export interface LyricsCandidateDecisionView {
  status: LyricsMatchDecision['status'];
  confidence: 'high' | 'medium' | 'low' | null;
  reason?: string;
  provider: string | null;
  providerId: string | null;
  fromCache: boolean;
}

export interface LyricsCandidateResponse {
  identity: LyricsPlan | null;
  candidates: LyricsCandidateView[];
  decision: LyricsCandidateDecisionView;
}

export interface CandidateCacheEntry {
  at: number;
  identity: LyricsPlan | null;
  candidates: LyricsCandidateMatch[];
  decision: LyricsMatchDecision;
}
