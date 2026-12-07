/**
 * play_next 写工具：把一组条目插到播放队列下一首位置（执行真正的变更，通常需用户审批）。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface PlayNextToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  enqueueItems(items: MusicItem[], mode: 'append' | 'next' | 'now'): { count: number; mode: string };
}

export function createPlayNextTool(deps: PlayNextToolDeps) {
  return createTool({
    id: 'play_next',
    description:
      '把一组音乐条目插到播放队列的下一首位置（当前曲播完优先播它们；写操作，审批开启时需要用户确认）。' +
      '条目必须原样来自之前的检索结果；返回 count/mode。',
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
        return deps.enqueueItems(resolved.items, 'next');
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
