import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SubscriptionService } from '../../subscriptions/service.js';
import type { SubscriptionOverview, SubscriptionSourceView } from '../../subscriptions/types.js';
import { createSubscriptionsTool } from './subscriptions.js';

function source(partial: Partial<SubscriptionSourceView> = {}): SubscriptionSourceView {
  return {
    id: 20,
    group_id: null,
    platform: 'netease-podcast',
    kind: 'podcast_channel',
    target_id: '336404099',
    name: '示例频道',
    cover: null,
    author: null,
    description: null,
    extra: null,
    enabled: 1,
    last_checked_at: null,
    last_success_at: null,
    last_published_at: null,
    last_error: null,
    error_count: 0,
    bootstrap_done: 1,
    next_check_at: null,
    created_at: '2026-12-01 00:00:00',
    updated_at: '2026-12-01 00:00:00',
    group_name: null,
    unreadCount: 0,
    ...partial,
  };
}

test('subscriptions list：模型文本包含 subscriptionId/platform/targetId 与来源未读', async () => {
  const overview: SubscriptionOverview = {
    groups: [
      {
        id: 1,
        name: 'Alpha',
        cover: null,
        description: null,
        unreadCount: 2,
        latestPublishedAt: null,
        targets: [
          source({ id: 12, group_id: 1, unreadCount: 1, name: 'Alpha 电台' }),
          source({
            id: 13,
            group_id: 1,
            platform: 'bilibili',
            kind: 'up',
            target_id: '3493274958433055',
            name: '示例频道',
          }),
        ],
      },
    ],
    standalone: [source({ id: 20, unreadCount: 1 })],
    unreadTotal: 3,
  };
  const tool = createSubscriptionsTool({
    service: {
      overview: () => overview,
      updates: () => [],
      checkOne: async () => null,
      checkAll: async () => ({ checked: 0, inserted: 0, unread: 0, errors: 0 }),
    } as unknown as SubscriptionService,
  });
  const input = tool.inputSchema.parse({ action: 'list' });
  const output = await tool.execute(input, { toolCallId: 's1' });
  const text = tool.toModelOutput!({ input, output }).value;
  assert.match(text, /人物组 1 \/ 单源 1/);
  assert.match(text, /\[订阅 12\] netease-podcast\/podcast_channel 336404099 Alpha 电台（1 未读）/);
  assert.match(text, /\[订阅 13\] bilibili\/up 3493274958433055 示例频道/);
  assert.match(text, /\[订阅 20\] netease-podcast\/podcast_channel 336404099 示例频道（1 未读）/);
});
