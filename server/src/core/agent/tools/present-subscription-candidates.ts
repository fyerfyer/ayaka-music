/**
 * present_subscription_candidates：把订阅发现结果渲染成结构化候选卡。
 * 模型只拿 ack，UI 拿完整候选；与 present_recommendations 同一套输出契约思路。
 */
import { z } from 'zod';
import { createTool } from './spec.js';

const candidateSchema = z.object({
  platform: z.string(),
  kind: z.enum(['podcast_channel', 'artist', 'up', 'rss']),
  targetId: z.string(),
  name: z.string(),
  avatar: z.string().optional(),
  description: z.string().optional(),
  fans: z.number().optional(),
  worksCount: z.number().optional(),
  musicRatio: z.number().optional(),
  score: z.number().optional(),
  nameMatch: z.number().optional(),
  channelKind: z.enum(['official', 'fan', 'playlist', 'unknown']).optional(),
  relation: z.enum(['self', 'fan', 'related', 'unknown']).optional(),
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
  ownerName: z.string().optional(),
  matchedAlias: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  evidence: z.array(z.string()).optional(),
  matchCount: z.number().optional(),
  verified: z.boolean().optional(),
  sourceQuery: z.string().optional(),
  sourceTag: z.string().optional(),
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
  reasons: z.array(z.string()).default([]),
  latest: z
    .array(
      z.object({
        platform: z.string(),
        id: z.string(),
        title: z.string(),
        artist: z.string().optional(),
        publishedAt: z.number().optional(),
      }),
    )
    .default([]),
  alreadySubscribed: z.boolean().optional(),
  groupName: z.string().optional(),
});

export function createPresentSubscriptionCandidatesTool() {
  return createTool({
    id: 'present_subscription_candidates',
    description:
      '把 discover_subscriptions 的候选渲染成可订阅卡片（含封面/原因/最新节目/订阅按钮）。' +
      'intro 用一句说明推荐依据；candidates 必须原样来自 discover_subscriptions 结果。' +
      'UI 会渲染“订阅”按钮；不要再用 Markdown 重复整份候选列表。',
    inputSchema: z.object({
      intro: z.string().min(1),
      candidates: z.array(candidateSchema).min(1).max(24),
    }),
    outputSchema: z.object({
      intro: z.string(),
      candidates: z.array(candidateSchema),
    }),
    execute: async (input) => input,
    toModelOutput: ({ output }) => ({
      type: 'text',
      value: `已向用户展示 ${output.candidates.length} 个订阅候选。不要再重复整份列表，用一两句话补充说明即可。`,
    }),
    summarize: (output) => `订阅候选 ${output.candidates.length} 个`,
  });
}
