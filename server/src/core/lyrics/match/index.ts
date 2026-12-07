export {
  extractArtistCandidates,
  extractQuotedTitle,
  isGenericTitle,
  isNoiseSegment,
  isPlaceholderText,
  itemTags,
  splitArtistNames,
  splitArtists,
  stripFeatCredit,
  textSimilarity,
  titleCandidates,
  type TitleCandidate,
  type TitleCandidateSource,
} from './identity.js';
export { evaluateCandidate, scoreCandidate } from './score.js';
export { dedupeMatches, selectCandidateWindow } from './dedupe.js';
export { previewLyrics } from './preview.js';
export { LyricsMatchEngine, type LyricsMatchDecideOptions, type LyricsMatchEngineOptions } from './engine.js';
export type {
  CandidateEvaluation,
  CandidateSignals,
  LyricsCandidateMatch,
  LyricsMatchDecision,
  LyricsMatchStatus,
} from './types.js';
export {
  LYRICS_PLAN_VERSION,
  LyricsQueryPlanner,
  buildExtractMessages,
  buildTagsPlan,
  metadataHash,
  type LyricsQueryPlannerOptions,
} from './plan.js';
export {
  buildProviderQueries,
  providerQueryText,
  type BuildProviderQueriesOptions,
  type ProviderQuery,
} from './query.js';
export {
  LyricsReranker,
  buildRerankMessages,
  normalizeRanking,
  toRerankCandidate,
  type LyricsRerankCandidate,
  type LyricsRerankVerdict,
} from './rerank.js';
export { MATCHER_VERSION } from './cache.js';
export type { LyricsMatchCacheStore, LyricsMatchRow } from './cache.js';
export type {
  LyricsCandidate,
  LyricsIdentity,
  LyricsIdentityMode,
  LyricsPlan,
} from './types.js';
