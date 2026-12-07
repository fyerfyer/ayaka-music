/**
 * play_now 写工具：立即播放指定条目（打断当前播放，执行真正的变更，通常需用户审批）。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface PlayNowToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  enqueueItems(items: MusicItem[], mode: 'append' | 'next' | 'now'): { count: number; mode: string };
}

export function createPlayNowTool(deps: PlayNowToolDeps) {
  return createTool({
    id: 'play_now',
    description:
      '立即播放指定条目（会打断当前正在播的歌，只取第一条；写操作，审批开启时需要用户确认）。' +
      '条目必须原样来自之前的检索结果；返回 count/mode。用户说“现在放/马上听”时用。',
    inputSchema: z.object({
      items: z.array(slimMusicItemSchema).min(1).max(WRITE_TOOLS_MAX_ITEMS),
    }),
    outputSchema: z.object({
      count: z.number().optional(),
      mode: z.string().optional(),
      error: z.string().optional(),
    }),
    mutates: true,
    approval: 'always',
    execute: async (input) => {
      try {
        const resolved = resolveMusicItems(deps.resolveItem, input.items);
        if ('error' in resolved) return { error: resolved.error };
        return deps.enqueueItems(resolved.items.slice(0, 1), 'now');
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
