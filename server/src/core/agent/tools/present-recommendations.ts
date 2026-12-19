/**
 * present_recommendations：结构化推荐输出。
 * UI 拿完整 groups/items 渲染可操作卡片；模型只收到一句 ack（避免重复整份列表烧 token）。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { z } from 'zod';
import { createTool } from './spec.js';
import { slimMusicItem, slimMusicItemSchema } from './shared.js';

const groupSchema = z.object({
  title: z.string().min(1).describe('分组标题（如番剧名 / 推荐主题）'),
  reason: z.string().optional().describe('为什么推荐这一组（一句话）'),
  items: z.array(slimMusicItemSchema).min(1).max(30),
});

export const recommendationsSchema = z.object({
  intro: z.string().optional().describe('给用户的一句开场说明'),
  groups: z.array(groupSchema).min(1).max(20),
});

export type Recommendations = z.infer<typeof recommendationsSchema>;

export interface PresentRecommendationsDeps {
  resolveItem?: (platform: string, id: string) => MusicItem | null;
}

export function createPresentRecommendationsTool(deps: PresentRecommendationsDeps = {}) {
  return createTool({
    id: 'present_recommendations',
    description:
      '把最终推荐以结构化卡片展示给用户（分组 + 理由 + 可播放条目）。确定要给出推荐列表时优先用它，而不是在 Markdown 里重复整份列表；' +
      'items 的 platform/id 必须原样来自工具结果。服务端会重新从索引还原条目并覆盖 playable；无法还原的条目会被移除。' +
      '不可播条目会标红；组标题/理由写“可直接播放”但含 VIP 时会产生警告。最多 20 组、每组 30 条，超过时合并相近分组或分批交付。调用后只需一句简短收尾，不要再重复整份列表。',
    inputSchema: recommendationsSchema,
    execute: async (input) => {
      // 模型只能看到 search/collect 的文本结果（不含 cover），推荐卡必须在
      // 服务端用 recent-results/tracks 回填展示字段；同时以服务端 playable 为准，
      // 不接受模型自己填的 playable=true。
      const warnings: string[] = [];
      let unresolved = 0;
      let unplayable = 0;
      let total = 0;
      const groups = input.groups
        .map((group) => ({
          ...group,
          items: group.items.flatMap((item) => {
            const resolved = deps.resolveItem?.(item.platform, item.id);
            if (deps.resolveItem && !resolved) {
              unresolved += 1;
              return [];
            }
            const slim = resolved
              ? slimMusicItem(resolved)
              : { ...item, playable: item.playable === false ? false : undefined };
            total += 1;
            if (slim.playable === false) unplayable += 1;
            return [slim];
          }),
        }))
        .filter((group) => group.items.length > 0);
      if (unresolved > 0) {
        warnings.push(
          `已移除 ${unresolved} 条无法从服务端索引还原的条目；不要再次使用这些 platform/id。`,
        );
      }
      if (unplayable > 0) {
        warnings.push(
          `本批有 ${unplayable}/${total} 条标记不可播（VIP/无版权）；卡片会标红，不要把 VIP 说成可直接播放。`,
        );
      }
      for (const group of groups) {
        if (
          /可直接播放|(?<!不)可播放|无需\s*VIP|非\s*VIP|免费/i.test(
            `${group.title} ${group.reason ?? ''}`,
          ) &&
          group.items.some((item) => item.playable === false)
        ) {
          warnings.push(
            `「${group.title}」包含不可播条目，不能称为可直接播放；请改用可播替代源或 find_playable_alternative。`,
          );
        }
      }
      return {
        ...input,
        groups,
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
    toModelOutput: ({ output }) => {
      const warnings = (output as { warnings?: string[] }).warnings ?? [];
      return {
        type: 'text',
        value: [
          `已向用户展示 ${output.groups.length} 组推荐（共 ${output.groups.reduce(
            (sum, group) => sum + group.items.length,
            0,
          )} 条）。不要再重复整份列表，用一两句话补充说明即可。`,
          ...warnings.map((warning) => `注意：${warning}`),
        ].join('\n'),
      };
    },
    summarize: (output) => `推荐卡片 ${output.groups.length} 组`,
  });
}
