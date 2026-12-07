/**
 * discover_subscriptions：跨源发现可订阅的播客频道/UP 主/歌手。
 * 只做检索与质量打分；写订阅走 manage_subscription（审批）。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import type { SubscriptionDiscoveryService } from '../../subscriptions/discovery/index.js';

const candidateSchema = z.object({
  platform: z.string(),
  kind: z.enum(['podcast_channel', 'artist', 'up', 'rss']),
  targetId: z.string(),
  name: z.string(),
  avatar: z.string().optional(),
  description: z.string().optional(),
  fans: z.number().optional(),
  worksCount: z.number().optional(),
  lastPublishedAt: z.number().optional(),
  musicRatio: z.number().optional(),
  role: z.enum(['creator', 'collection', 'related']).optional(),
  ownership: z.enum(['self', 'fan', 'unknown']).optional(),
  llm: z
    .object({
      role: z.enum(['creator', 'collection', 'related']),
      ownership: z.enum(['self', 'fan', 'unknown']),
      queryFit: z.number(),
      musicFit: z.number(),
      confidence: z.number(),
      bucket: z.enum(['candidate', 'needs_confirmation', 'related', 'reject']),
      reason: z.string(),
      model: z.string().optional(),
      promptVersion: z.string().optional(),
    })
    .optional(),
  score: z.number(),
  reasons: z.array(z.string()),
  latest: z.array(z.unknown()),
  alreadySubscribed: z.boolean(),
  subscriptionId: z.number().optional(),
  groupId: z.number().optional(),
  sourceQuery: z.string().optional(),
  sourceTag: z.string().optional(),
  nameMatch: z.number().optional(),
  channelKind: z.enum(['official', 'fan', 'playlist', 'unknown']).optional(),
  relation: z.enum(['self', 'fan', 'related', 'unknown']).optional(),
  ownerName: z.string().optional(),
  matchedAlias: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  evidence: z.array(z.string()).optional(),
  matchCount: z.number().optional(),
  verified: z.boolean().optional(),
  latestError: z.string().optional(),
  lowActivity: z.boolean().optional(),
  semantic: z
    .object({
      creator: z.number(),
      content: z.number(),
      target: z.number().optional(),
      keep: z.boolean(),
      reason: z.string().optional(),
    })
    .optional(),
});

export interface DiscoverSubscriptionsDeps {
  discovery: SubscriptionDiscoveryService;
}

export function createDiscoverSubscriptionsTool(deps: DiscoverSubscriptionsDeps) {
  return createTool({
    id: 'discover_subscriptions',
    description:
      '跨源发现可订阅的播客频道 / 创作者 / 歌手；LLM 做 query 变体与 listwise 语义排序，单集证据、名字匹配和平台数据负责召回。' +
      '会自动补中日文/繁简/别名变体（如 示例企划→示例企劃、示例艺人→サンプルアーティスト），把官方歌手/UP 标成 creator，把自用/搬运/歌单合集标成 collection；合集可以进 candidates，不再要求本人。' +
      'rejected 是 LLM 判定不相关/听书/纯杂谈的候选；episodeChannels 是剩余“收录了该名字节目但不是目标”的频道。' +
      'queries 应是具体名字或非常具体的检索词（1–8 个，受 subscriptions.discovery.max_queries 限制）；mode 可强制 name/category；类别查询（“日本女唱见/VTuber”）也可以直接传，工具会自动映射 tags/keywords。' +
      '用户明确要女声/女唱见时传 vocal=female（已知男声会被过滤，unknown 保留）；tags 只用于“同类探索”，会退化为平台关键词搜索，结果在 explorations，不会和精确 candidates 混排。' +
      '类别请求（“日本女唱见/VTuber 的播客”）可以传 keywords（如 歌ってみた、歌枠、Vtuber、女性歌い手）直接搜频道简介，结果在 keywordChannels；具体名字可先用 listenbrainz_similar / taste_profile / web_search 获取。' +
      '日常找歌/找合集优先用 search_artists / search_music 的原始搜索结果；本工具适合确认具体人名、别名或需要语义排序/预览的深度发现。' +
      'previewEpisodes 会真实拉最新节目判断音乐内容；上游风控/失败时该候选保留但标记 latestError。' +
      '返回 candidates / explorations（含 score/reasons/latest/alreadySubscribed/channelKind）；让用户确认后用 manage_subscription 订阅，或直接用 present_subscription_candidates 展示。',
    inputSchema: z.object({
      queries: z.array(z.string().min(1)).max(16).default([]),
      mode: z
        .enum(['auto', 'name', 'category'])
        .optional()
        .describe('auto=自动识别；name=人名；category=类别/合集'),
      platforms: z.array(z.string()).optional().describe('默认所有声明 subscriptionTarget 的已启用插件'),
      limit: z.number().int().min(1).max(24).default(8),
      previewEpisodes: z.number().int().min(0).max(5).default(2),
      tags: z.array(z.string()).max(3).optional().describe('类别查询的标签种子，如 utaite、vtuber；作为平台关键词搜索'),
      keywords: z
        .array(z.string().min(1))
        .max(8)
        .optional()
        .describe('直接搜频道名/简介的关键词，如 歌ってみた、歌枠、Vtuber、女性歌い手；类别请求优先用它'),
      includeTalk: z.boolean().optional().describe('是否允许杂谈类频道，默认 false'),
      vocal: z
        .enum(['female', 'male', 'any'])
        .optional()
        .describe('用户明确要女声/女唱见时传 female；已知男声会被过滤，unknown 保留'),
    }),
    outputSchema: z.object({
      candidates: z.array(candidateSchema),
      rejected: z.array(candidateSchema).optional(),
      fuzzy: z.array(candidateSchema),
      explorations: z.array(candidateSchema),
      keywordChannels: z.array(candidateSchema),
      episodeChannels: z.array(candidateSchema),
      queries: z.array(z.string()),
      keywords: z.array(z.string()),
      mode: z.enum(['auto', 'name', 'category']).optional(),
      ambiguous: z.boolean().optional(),
      correctedQueries: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
      clarification: z.string().optional(),
      llm: z
        .object({
          enabled: z.boolean(),
          planner: z.boolean(),
          ranker: z.boolean(),
          fallback: z.boolean(),
          model: z.string().optional(),
          plannerMs: z.number().optional(),
          rankerMs: z.number().optional(),
          candidates: z.number().optional(),
          cached: z.boolean().optional(),
        })
        .optional(),
      errors: z.record(z.string(), z.string()),
      notes: z.string().optional(),
      diagnostics: z.object({
        searches: z.number(),
        previews: z.number(),
        judged: z.number(),
        judgeTimedOut: z.boolean(),
        blockedPlatforms: z.array(z.string()),
        elapsedMs: z.number(),
        aliasLookups: z.number().optional(),
        providerAliases: z.number().optional(),
        episodeSearches: z.number().optional(),
        episodeMatches: z.number().optional(),
        queries: z.object({
          exact: z.number(),
          alias: z.number(),
          keyword: z.number(),
          tag: z.number(),
        }),
      }),
    }),
    timeoutMs: 60_000,
    cacheTtlMs: 60_000,
    execute: async (input) => deps.discovery.discover(input),
    toModelOutput: ({ output }) => {
      const format = (candidate: (typeof output.candidates)[number], index: number): string => {
        const latest = candidate.latest[0] as { title?: string } | undefined;
        const kind =
          candidate.channelKind && candidate.channelKind !== 'unknown'
            ? `/${candidate.channelKind}`
            : '';
        const relation =
          candidate.role === 'collection'
            ? '/合集频道'
            : candidate.relation === 'fan'
              ? '/粉丝搬运'
              : candidate.relation === 'related'
                ? '/相关'
                : candidate.relation === 'self'
                  ? '/本人或官方'
                  : '';
        const evidence = candidate.evidence?.length
          ? `；收录：${candidate.evidence.slice(0, 2).join(' / ')}`
          : '';
        return `${index + 1}. [${candidate.platform}/${candidate.kind}/${candidate.targetId}] ${candidate.name}${kind}${relation}（${candidate.llm ? `语义 ${Math.round((candidate.llm.queryFit * 0.6 + candidate.llm.musicFit * 0.4) * 100)}%` : `${candidate.score} 分`}，名字匹配 ${Math.round((candidate.nameMatch ?? 0) * 100)}%）` +
          `${candidate.ownerName && candidate.ownerName !== candidate.name ? `；上传者：${candidate.ownerName}` : ''}` +
          `${candidate.llm?.reason ? `；AI：${candidate.llm.reason}` : ''}` +
          `${candidate.reasons.slice(0, 2).join('；')}` +
          `${evidence}` +
          `${latest?.title ? `；最新：${latest.title}` : ''}` +
          `${candidate.alreadySubscribed ? '；已订阅' : ''}`;
      };
      const lines = output.candidates.map(format);
      const fuzzy = output.fuzzy.map(format);
      const keyword = output.keywordChannels.map(format);
      const explore = output.explorations.map(format);
      const episodes = output.episodeChannels.map(format);
      return {
        type: 'text',
        value: [
          `精确匹配 ${output.candidates.length} 个（${output.queries.join('、')}；模式 ${output.mode ?? 'auto'}）`,
          ...lines,
          output.fuzzy.length > 0 ? `名字相近/关联艺人 ${output.fuzzy.length} 个（需确认是不是同一个人）：` : '',
          ...fuzzy,
          output.episodeChannels.length > 0
            ? `收录该名字节目的频道 ${output.episodeChannels.length} 个（不是本人，订阅前确认）：`
            : '',
          ...episodes,
          output.keywordChannels.length > 0
            ? `关键词发现 ${output.keywordChannels.length} 个（${output.keywords.join('、')}；不是同一个人）：`
            : '',
          ...keyword,
          output.explorations.length > 0 ? `同类探索 ${output.explorations.length} 个（标签结果，不能当成同一个人）：` : '',
          ...explore,
          output.ambiguous
            ? `同名/别名较多：先问用户日文名、平台或代表曲，不要直接替用户认定。`
            : '',
          output.correctedQueries?.length
            ? `名字纠正：${output.correctedQueries.map((item) => `${item.from}→${item.to}`).join('、')}`
            : '',
          output.clarification ? `需要澄清：${output.clarification}` : '',
          output.notes ?? '',
          `搜索 ${output.diagnostics.searches} / 预览 ${output.diagnostics.previews} / LLM 判定 ${output.diagnostics.judged}${output.diagnostics.judgeTimedOut ? '（超时）' : ''}；${output.diagnostics.elapsedMs}ms`,
          Object.keys(output.errors).length > 0 ? `部分失败：${JSON.stringify(output.errors)}` : '',
          '用 present_subscription_candidates 展示；订阅前让用户确认。',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) => `订阅发现 ${output.candidates.length} 个候选`,
  });
}
