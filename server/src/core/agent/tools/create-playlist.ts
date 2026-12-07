/**
 * create_playlist 写工具：把一组条目打包成新歌单（执行真正的变更，通常需用户审批）。
 * 入参条目为模型回传的精简形态，经 resolveItem 脱水还原后走 Library。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface CreatePlaylistToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  createPlaylist(name: string, items: MusicItem[]): { playlistId: number; name: string; count: number };
}

export function createCreatePlaylistTool(deps: CreatePlaylistToolDeps) {
  return createTool({
    id: 'create_playlist',
    description:
      '把一组音乐条目打包成新歌单（写操作，审批开启时需要用户确认）。' +
      '条目必须原样来自之前 search_music / get_artist_works / import_url 的结果，禁止凭空虚构 platform/id；返回 playlistId/name/count 或 error。' +
      '用户表达“存成歌单/收藏这批/打包”时使用。',
    inputSchema: z.object({
      name: z.string().min(1).describe('歌单名'),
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
        return deps.createPlaylist(input.name, resolved.items);
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
