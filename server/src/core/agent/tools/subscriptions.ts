/**
 * subscriptions：只读查看订阅、更新流与手动检查。
 * 写操作（订阅/取消）在 manage_subscription，审批策略不同。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import type { SubscriptionService } from '../../subscriptions/service.js';
import type {
  SubscriptionOverview,
  SubscriptionSourceView,
  SubscriptionUpdateView,
} from '../../subscriptions/types.js';

export interface SubscriptionsToolDeps {
  service: SubscriptionService;
}

type Output =
  | { action: 'list'; overview: SubscriptionOverview }
  | { action: 'updates'; updates: SubscriptionUpdateView[] }
  | { action: 'check'; result: unknown };

function formatSource(source: SubscriptionSourceView, indent = ''): string {
  const flags = [
    source.unreadCount > 0 ? `${source.unreadCount} 未读` : '',
    source.enabled === 0 ? '已停用' : '',
    source.last_error ? `上次失败: ${source.last_error}` : '',
  ].filter(Boolean);
  return `${indent}- [订阅 ${source.id}] ${source.platform}/${source.kind} ${source.target_id} ${source.name}${flags.length > 0 ? `（${flags.join('；')}）` : ''}`;
}

function checkResultText(result: unknown): string {
  if (!result || typeof result !== 'object') return '订阅检查完成';
  const value = result as Record<string, unknown>;
  if (typeof value.subscriptionId === 'number') {
    return [
      `检查「${String(value.name ?? value.subscriptionId)}」：抓取 ${Number(value.fetched ?? 0)} 条，新增 ${Number(value.inserted ?? 0)}，未读 ${Number(value.unread ?? 0)}${value.error ? `，错误：${String(value.error)}` : ''}`,
    ].join('');
  }
  return `检查完成：${Number(value.checked ?? 0)} 个订阅，新增 ${Number(value.inserted ?? 0)} 条，未读 ${Number(value.unread ?? 0)}，错误 ${Number(value.errors ?? 0)} 个`;
}

export function createSubscriptionsTool(deps: SubscriptionsToolDeps) {
  return createTool({
    id: 'subscriptions',
    description:
      '查看本地订阅：action=list 返回人物组/单源订阅、未读数以及真实 subscriptionId/platform/targetId；action=updates 返回最近更新流（可按 unreadOnly/groupId 过滤）；' +
      'action=check 立即检查一个或全部订阅（有风控，非必要不要频繁调用）。' +
      '订阅的增删用 manage_subscription。返回的 platform/targetId/subscriptionId 来自真实订阅数据，可直接用于播放/下载/加歌单或取消订阅。',
    inputSchema: z.object({
      action: z.enum(['list', 'updates', 'check']).default('list'),
      groupId: z.number().int().positive().optional(),
      subscriptionId: z.number().int().positive().optional(),
      unreadOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    timeoutMs: 120_000,
    cacheTtlMs: 60_000,
    execute: async (input): Promise<Output> => {
      if (input.action === 'list') {
        return { action: 'list', overview: deps.service.overview() };
      }
      if (input.action === 'updates') {
        return {
          action: 'updates',
          updates: deps.service.updates({
            ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
            ...(input.subscriptionId !== undefined ? { subscriptionId: input.subscriptionId } : {}),
            ...(input.unreadOnly ? { unreadOnly: true } : {}),
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          }),
        };
      }
      if (input.subscriptionId !== undefined) {
        return { action: 'check', result: await deps.service.checkOne(input.subscriptionId) };
      }
      return { action: 'check', result: await deps.service.checkAll() };
    },
    toModelOutput: ({ output }) => {
      if (output.action === 'list') {
        const groups = output.overview.groups.map((group) => {
          const sources = group.targets.map((target) => formatSource(target, '  '));
          return [`- ${group.name}（${group.unreadCount} 未读；${group.targets.length} 个来源）`, ...sources].join(
            '\n',
          );
        });
        const standalone = output.overview.standalone.map((target) => formatSource(target));
        return {
          type: 'text',
          value: [
            `未读总计 ${output.overview.unreadTotal}（人物组 ${output.overview.groups.length} / 单源 ${output.overview.standalone.length}）`,
            ...groups,
            ...standalone,
            groups.length + standalone.length === 0 ? '还没有订阅。' : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      }
      if (output.action === 'updates') {
        const lines = output.updates.map(
          (update, index) =>
            `${index + 1}. [订阅 ${update.subscription_id} ${update.subscription_name}] [${update.platform}/${update.track_id}] ${update.title} — ${update.artist}` +
            `${update.published_at ? `（${new Date(update.published_at * 1000).toISOString().slice(0, 10)}）` : ''}` +
            `${update.read_at ? '' : ' [未读]'}` +
            `${update.source_count > 1 ? ` [${update.source_count} 个来源]` : ''}`,
        );
        return {
          type: 'text',
          value: lines.length > 0 ? lines.join('\n') : '没有符合条件的更新。',
        };
      }
      return { type: 'text', value: checkResultText(output.result) };
    },
    summarize: (output) => {
      if (output.action === 'list') {
        return `订阅 ${output.overview.groups.length} 个人物组 / ${output.overview.standalone.length} 个单源，未读 ${output.overview.unreadTotal}`;
      }
      if (output.action === 'updates') return `更新 ${output.updates.length} 条`;
      return '订阅检查完成';
    },
  });
}
