/**
 * download_tracks 写工具：批量下载一组条目（执行真正的变更，通常需用户审批）。
 */
import { createTool } from './spec.js';
import { qualitySchema } from '@ayaka-music-pipe/plugin-sdk';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { WRITE_TOOLS_MAX_ITEMS, resolveMusicItems, slimMusicItemSchema, toolError } from './shared.js';

export interface DownloadTracksToolDeps {
  resolveItem(platform: string, id: string): MusicItem | null;
  downloadItems(items: MusicItem[], quality?: z.infer<typeof qualitySchema>): { count: number };
}

export function createDownloadTracksTool(deps: DownloadTracksToolDeps) {
  return createTool({
    id: 'download_tracks',
    description:
      '批量下载一组音乐条目到本地下载目录（写操作，审批开启时需要用户确认）。' +
      '条目必须原样来自之前的检索结果；quality 缺省用下载器默认；返回 count 或 error。下载是后台任务，不要等待完成再回复。',
    inputSchema: z.object({
      items: z.array(slimMusicItemSchema).min(1).max(WRITE_TOOLS_MAX_ITEMS),
      quality: qualitySchema.optional().describe('音质，缺省用下载器默认'),
    }),
    outputSchema: z.object({ count: z.number().optional(), error: z.string().optional() }),
    mutates: true,
    approval: 'always',
    execute: async (input) => {
      try {
        const resolved = resolveMusicItems(deps.resolveItem, input.items);
        if ('error' in resolved) return { error: resolved.error };
        return deps.downloadItems(resolved.items, input.quality);
      } catch (err) {
        return { ...toolError(err) };
      }
    },
  });
}
