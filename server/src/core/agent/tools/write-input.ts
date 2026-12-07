/**
 * 写工具输入的服务端预解析：
 * - 审批卡展示用 enrichSlimItem 覆盖模型回传的标题/艺人/封面，优先显示服务端已知元数据；
 * - 索引里不存在的 platform:id 在审批卡上明确标记“服务端未找到”，执行阶段由写工具拒绝。
 *
 * AI SDK 的 refineToolInput 在工具调用解析后、审批与执行前运行，正好可以在这里做展示层补全。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { enrichSlimItem } from './shared.js';
import type { ToolSpec } from './spec.js';

type ResolveItem = (platform: string, id: string) => MusicItem | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只处理带 `items` 的工具输入；其他写工具（订阅等）原样返回。 */
export function refineWriteInput(input: unknown, resolveItem: ResolveItem): unknown {
  if (!isRecord(input) || !Array.isArray(input.items)) return input;
  const items = input.items.map((item) => {
    if (!isRecord(item) || typeof item.platform !== 'string' || typeof item.id !== 'string') {
      return item;
    }
    return enrichSlimItem(resolveItem, {
      platform: item.platform,
      id: item.id,
      title: typeof item.title === 'string' ? item.title : '',
      artist: typeof item.artist === 'string' ? item.artist : '',
      ...(typeof item.album === 'string' ? { album: item.album } : {}),
      ...(typeof item.cover === 'string' ? { cover: item.cover } : {}),
      ...(typeof item.duration === 'number' ? { duration: item.duration } : {}),
      ...(typeof item.publishedAt === 'number' ? { publishedAt: item.publishedAt } : {}),
      ...(item.type === 'music' || item.type === 'podcast' ? { type: item.type } : {}),
      ...(typeof item.playable === 'boolean' ? { playable: item.playable } : {}),
      ...(isRecord(item.extra) ? { extra: item.extra } : {}),
    });
  });
  return { ...input, items };
}

/** 为 mutating 工具生成 refineToolInput 映射（键 = 工具 id）。 */
export function buildWriteInputRefiners(
  specs: ToolSpec[],
  resolveItem: ResolveItem,
): Record<string, (input: unknown) => unknown> {
  const out: Record<string, (input: unknown) => unknown> = {};
  for (const spec of specs) {
    if (!spec.mutates) continue;
    out[spec.id] = (input: unknown) => refineWriteInput(input, resolveItem);
  }
  return out;
}
