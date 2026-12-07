/**
 * enqueue 写工具：把一组条目追加到播放队列尾部（执行真正的变更，通常需用户审批）。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface EnqueueToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  enqueueItems(items: MusicItem[], mode: 'append' | 'next' | 'now'): { count: number; mode: string };
}

export function createEnqueueTool(deps: EnqueueToolDeps) {
  return createTool({
    id: 'enqueue',
    description:
      '把一组音乐条目追加到播放队列尾部（写操作，审批开启时需要用户确认）。条目必须原样来自之前的检索结果；返回 count/mode。' +
      '想插到下一首用 play_next，想立即打断当前播放用 play_now。',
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
        return deps.enqueueItems(resolved.items, 'append');
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
