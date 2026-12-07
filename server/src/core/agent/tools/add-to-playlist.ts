/**
 * add_to_playlist 写工具：把条目追加进已有歌单（执行真正的变更，通常需用户审批）。
 * playlistId 由模型先经 library({action:'playlist'}) 只读工具发现。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface AddToPlaylistToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  addToPlaylist(playlistId: number, items: MusicItem[]): { playlistId: number; name: string; count: number };
}

export function createAddToPlaylistTool(deps: AddToPlaylistToolDeps) {
  return createTool({
    id: 'add_to_playlist',
    description:
      '把一组音乐条目追加进已有歌单（写操作，审批开启时需要用户确认）。playlistId 先用 library({action:"playlist"}) 查；' +
      '条目必须原样来自之前的检索结果；返回 playlistId/name/count 或 error。用户拒绝后不要重复同一调用。',
    inputSchema: z.object({
      playlistId: z.number().int().positive().describe('目标歌单 id'),
      items: z.array(slimMusicItemSchema).min(1).max(WRITE_TOOLS_MAX_ITEMS),
    }),
    outputSchema: z.object({
      playlistId: z.number().optional(),
      name: z.string().optional(),
      count: z.number().optional(),
      error: z.string().optional(),
    }),
    mutates: true,
    approval: 'always',
    execute: async (input) => {
      try {
        const resolved = resolveMusicItems(deps.resolveItem, input.items);
        if ('error' in resolved) return { error: resolved.error };
        return deps.addToPlaylist(input.playlistId, resolved.items);
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
