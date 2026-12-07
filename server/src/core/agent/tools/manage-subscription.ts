/**
 * manage_subscription：订阅/取消订阅（写操作，审批开启时需用户确认）。
 * 支持一次订阅多个源并归入同一人物组；不做自动跨平台身份合并。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import type { SubscriptionService } from '../../subscriptions/service.js';
import { toolError } from './shared.js';

const targetSchema = z.object({
  platform: z.string().min(1),
  targetId: z.string().min(1),
  kind: z.enum(['podcast_channel', 'artist', 'up', 'rss']).optional(),
  name: z.string().optional(),
  cover: z.string().optional(),
  author: z.string().optional(),
  description: z.string().optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
});

export interface ManageSubscriptionDeps {
  service: SubscriptionService;
}

export function createManageSubscriptionTool(deps: ManageSubscriptionDeps) {
  return createTool({
    id: 'manage_subscription',
    description:
      '订阅或取消订阅（写操作，审批开启时需要用户确认）。action=subscribe 接受 1–8 个 targets；同一人物在多个平台都有源时，传同一 groupName 把它们绑定为人物组。' +
      'target 的 platform/targetId 必须来自 discover_subscriptions、search_artists 或 get_artist_works 的真实结果。' +
      'action=unsubscribe 用 subscriptionIds 删除。不要凭记忆编造频道 id。',
    inputSchema: z.object({
      action: z.enum(['subscribe', 'unsubscribe']),
      targets: z.array(targetSchema).min(1).max(8).optional(),
      subscriptionIds: z.array(z.number().int().positive()).min(1).max(20).optional(),
      groupName: z.string().optional().describe('subscribe 时把多个源归入同一人物组'),
    }),
    outputSchema: z.object({
      ok: z.boolean(),
      subscribed: z.array(z.unknown()).optional(),
      removed: z.number().optional(),
      error: z.string().optional(),
    }),
    mutates: true,
    approval: 'always',
    timeoutMs: 60_000,
    execute: async (input) => {
      try {
        if (input.action === 'subscribe') {
          if (!input.targets || input.targets.length === 0) {
            return { ok: false, error: 'subscribe 需要 targets' };
          }
          const subscribed = [];
          for (const target of input.targets) {
            subscribed.push(
              await deps.service.add({
                platform: target.platform,
                targetId: target.targetId,
                ...(target.kind ? { kind: target.kind } : {}),
                ...(target.name ? { name: target.name } : {}),
                ...(target.cover ? { cover: target.cover } : {}),
                ...(target.author ? { author: target.author } : {}),
                ...(target.description ? { description: target.description } : {}),
                ...(target.extra ? { extra: target.extra } : {}),
                ...(input.groupName ? { groupName: input.groupName } : {}),
              }),
            );
          }
          return { ok: true, subscribed };
        }
        if (!input.subscriptionIds || input.subscriptionIds.length === 0) {
          return { ok: false, error: 'unsubscribe 需要 subscriptionIds' };
        }
        let removed = 0;
        for (const id of input.subscriptionIds) {
          if (deps.service.remove(id)) removed += 1;
        }
        return { ok: true, removed };
      } catch (err) {
        return { ok: false, ...toolError(err) };
      }
    },
    toModelOutput: ({ output }) => ({
      type: 'text',
      value: output.ok
        ? `操作完成：订阅 ${output.subscribed?.length ?? 0} 个源，删除 ${output.removed ?? 0} 个订阅。`
        : `操作失败：${output.error ?? '未知错误'}`,
    }),
    summarize: (output) => (output.ok ? '订阅操作完成' : `订阅操作失败：${output.error ?? ''}`),
  });
}
