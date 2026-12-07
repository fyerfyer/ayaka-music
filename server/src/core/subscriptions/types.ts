/** 订阅域公共类型：人物组、来源、更新流与发现候选。 */
import type {
  MusicItem,
  SubscriptionTargetDetail,
  SubscriptionTargetKind,
} from '@ayaka-music-pipe/plugin-sdk';

export interface SubscriptionGroupRow {
  id: number;
  name: string;
  cover: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionRow {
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
  bootstrap_done: number;
  next_check_at: string | null;
  created_at: string;
  updated_at: string;
}

export type SubscriptionUpdateKind = 'music' | 'talk' | 'other';

export interface SubscriptionUpdateRow {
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
  content_kind: SubscriptionUpdateKind;
  music_score: number;
  read_at: string | null;
  created_at: string;
}

/** 订阅视图：平铺来源 + 负责展示的组信息。 */
export interface SubscriptionView extends SubscriptionRow {
  group_name: string | null;
}

/** 订阅来源视图：带该来源自己的未读数（overview 返回）。 */
export interface SubscriptionSourceView extends SubscriptionView {
  unreadCount: number;
}

export interface ImportableSubscriptionTarget extends SubscriptionTargetDetail {
  alreadySubscribed: boolean;
  subscriptionId?: number;
}

export interface SubscriptionImportResult {
  inserted: number;
  skipped: number;
  subscriptions: SubscriptionView[];
}

export interface SubscriptionGroupView {
  id: number;
  name: string;
  cover: string | null;
  description: string | null;
  targets: SubscriptionSourceView[];
  unreadCount: number;
  latestPublishedAt: number | null;
}

export interface SubscriptionOverview {
  groups: SubscriptionGroupView[];
  standalone: SubscriptionSourceView[];
  unreadTotal: number;
}

export interface SubscriptionUpdateView extends SubscriptionUpdateRow {
  track: MusicItem;
  group_name: string | null;
  subscription_name: string;
  source_count: number;
  alternatives: Array<{
    platform: string;
    subscription_id: number;
    track_id: string;
    title: string;
    read_at: string | null;
  }>;
}

export type DiscoveredChannelKind = 'official' | 'fan' | 'playlist' | 'unknown';
/** 候选是什么：创作者本人 / 合集频道 / 只相关。与 ownership 分开，避免“合集”被当成假账号。 */
export type SubscriptionRole = 'creator' | 'collection' | 'related';
/** 谁在维护：本人/官方、粉丝/搬运/自用合集、未知。 */
export type SubscriptionOwnership = 'self' | 'fan' | 'unknown';

/** 兼容 Agent/UI 的语义分；LLM verdict 会映射到这几个字段。 */
export interface ChannelVerdict {
  creator: number;
  content: number;
  target?: number;
  keep: boolean;
  reason?: string;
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
  /** 该候选来自哪个输入名字（拼写纠正后）。 */
  sourceQuery?: string;
  /** 该候选来自哪个类别标签（仅同类探索）。 */
  sourceTag?: string;
  /** 名字匹配分 0–1。 */
  nameMatch?: number;
  /** 官方/粉丝/歌单/未知（按名字/描述分类）。 */
  channelKind?: DiscoveredChannelKind;
  /** 本人/官方 vs 粉丝/搬运 vs 只相关；由名字、上传者和平台信号共同判断。 */
  relation?: 'self' | 'fan' | 'related' | 'unknown';
  /** 候选角色：创作者 / 合集频道 / 只相关。播客合集可以进主候选。 */
  role?: SubscriptionRole;
  /** 维护者：本人/官方、粉丝/搬运/自用合集、未知。 */
  ownership?: SubscriptionOwnership;
  /** LLM listwise 排序结果（enabled 时）；UI 用 bucket/reason，Agent 用 role/ownership。 */
  llm?: {
    role: SubscriptionRole;
    ownership: SubscriptionOwnership;
    queryFit: number;
    musicFit: number;
    confidence: number;
    bucket: 'candidate' | 'needs_confirmation' | 'related' | 'reject';
    reason: string;
    model?: string;
    promptVersion?: string;
  };
  /** 频道上传者/UP 主显示名（与频道名不同时用于识别粉丝频道）。 */
  ownerName?: string;
  /** 平台给出的全部别名（译名/罗马字），可展示“也叫 …”。 */
  aliases?: string[];
  /** 命中的平台别名（如 示例艺人）。 */
  matchedAlias?: string;
  /** 单集证据：该频道收录了哪些相关节目。 */
  evidence?: string[];
  /** 单集证据条数。 */
  matchCount?: number;
  /** 平台侧官方认证（目前只有 B 站组织认证能可靠判断）。 */
  verified?: boolean;
  /** 最新内容预览失败时的原因；候选仍保留但降权。 */
  latestError?: string;
  /** 投稿/粉丝都很少的小频道；只在 fuzzy 中展示。 */
  lowActivity?: boolean;
  /** Jev 语义判定（关键词/小频道才会调用）；UI 可显示“非音乐/非目标”提示。 */
  semantic?: {
    creator: number;
    content: number;
    target?: number;
    keep: boolean;
    reason?: string;
  };
}

export interface DiscoveryResult {
  /** 高置信精确名字匹配结果。 */
  candidates: DiscoveredChannel[];
  /** LLM 判定不相关/听书/纯杂谈的候选；UI 放在“更多/为什么没找到”里，便于排查。 */
  rejected?: DiscoveredChannel[];
  /** 名字相近但不够确定的结果；UI 必须标注“需确认”。 */
  fuzzy: DiscoveredChannel[];
  /** 标签扩展出来的同类探索结果；不与 candidates 混排。 */
  explorations: DiscoveredChannel[];
  /** 直接按「歌ってみた / 歌枠 / Vtuber」等频道关键词发现的频道。 */
  keywordChannels: DiscoveredChannel[];
  /** 收录了该名字节目的频道（不保证是本人；冷门唱见兜底）。 */
  episodeChannels: DiscoveredChannel[];
  queries: string[];
  keywords: string[];
  /** auto/name/category；UI 用它显示“按类别发现”或“按人名搜索”。 */
  mode?: 'auto' | 'name' | 'category';
  /** 同名/别名冲突较多，建议补充日文名/平台/代表曲。 */
  ambiguous?: boolean;
  /** 保守纠错：Alhpa → Alpha；UI 必须展示。 */
  correctedQueries?: Array<{ from: string; to: string }>;
  /** 歧义时 LLM 生成的一句澄清问题。 */
  clarification?: string;
  /** 本次发现实际使用的 LLM 状态（失败/回退要明确告诉 UI）。 */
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
  diagnostics: DiscoveryDiagnostics;
}

export interface DiscoveryDiagnostics {
  searches: number;
  previews: number;
  judged: number;
  judgeTimedOut: boolean;
  blockedPlatforms: string[];
  elapsedMs: number;
  /** 外部 provider 别名查询次数/命中数。 */
  aliasLookups?: number;
  providerAliases?: number;
  /** 单集证据补搜次数/命中单集数。 */
  episodeSearches?: number;
  episodeMatches?: number;
  queries: {
    exact: number;
    alias: number;
    keyword: number;
    tag: number;
  };
}

export interface SubscriptionDiscoveryConfig {
  maxQueries: number;
  maxAliases: number;
  maxKeywords: number;
  /** 类别标签同类探索上限；作为平台关键词兜底。 */
  maxTags: number;
  maxPreviews: number;
  requestGapMs: number;
  deadlineMs: number;
  aliasLookup: boolean;
  aliasLookupTimeoutMs: number;
  maxProviderAliases: number;
  maxEpisodeSearches: number;
  episodeLimit: number;
  llm: {
    enabled: boolean;
    plannerTimeoutMs: number;
    rankerTimeoutMs: number;
    maxCandidates: number;
    cacheTtlMs: number;
  };
}

export interface AddSubscriptionInput {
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
}

export interface SubscriptionServiceConfig {
  enabled: boolean;
  pollIntervalMin: number;
  bootstrapLimit: number;
  fetchLimit: number;
  retentionDays: number;
  requestGapMs: number;
}
