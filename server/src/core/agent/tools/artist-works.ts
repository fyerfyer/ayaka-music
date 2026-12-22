/**
 * get_artist_works 工具：展开歌手/UP主/播客频道的作品列表（分页）。
 * 入参为 ArtistItem 的精简形态（platform/id/name），经 PluginManager.getArtistWorks 路由。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem, PageResult } from '@ayaka-music-pipe/plugin-sdk';
import { ARTIST_WORKS_MAX_ITEMS, READ_TOOL_CACHE_TTL_MS, formatSlimItemsForModel, slimMusicItem, slimMusicItemSchema, toolError } from './shared.js';

export interface GetArtistWorksDeps {
  getArtistWorks(
    artist: { platform: string; id: string; name: string },
    page: number,
  ): Promise<PageResult<MusicItem>>;
}

export function createGetArtistWorksTool(deps: GetArtistWorksDeps) {
  return createTool({
    id: 'get_artist_works',
    description:
      '展开歌手/UP主/播客频道的作品列表（分页，page 从 1 开始）。入参 platform/id/name 必须来自 search_artists 返回的歌手/频道容器；' +
      '返回 items/isEnd。用于“把这个歌手/UP主/频道的歌都列出来”或分页补全，不用于普通关键词搜索。',
    inputSchema: z.object({
      platform: z.string().min(1),
      id: z.string().min(1),
      name: z.string().min(1),
      page: z.number().int().min(1).default(1),
    }),
    outputSchema: z.object({
      items: z.array(slimMusicItemSchema),
      isEnd: z.boolean(),
      error: z.string().optional(),
    }),
    maxOutputBytes: 6 * 1024,
    cacheTtlMs: READ_TOOL_CACHE_TTL_MS,
    execute: async (input) => {
      try {
        const res = await deps.getArtistWorks(
          { platform: input.platform, id: input.id, name: input.name },
          input.page,
        );
        return { items: res.data.slice(0, ARTIST_WORKS_MAX_ITEMS).map(slimMusicItem), isEnd: res.isEnd };
      } catch (err) {
        return { items: [], isEnd: true, ...toolError(err) };
      }
    },
    toModelOutput: ({ output }) => ({
      type: 'text',
      value:
        `${output.items.length} 条作品${output.isEnd ? '（已到末页）' : '（还有下一页）'}\n` +
        formatSlimItemsForModel(output.items, ARTIST_WORKS_MAX_ITEMS),
    }),
    summarize: (output) => {
      const top = output.items
        .slice(0, 3)
        .map((item) => `${item.title} — ${item.artist} [${item.platform}/${item.id}]`)
        .join('；');
      return `作品 ${output.items.length} 条（isEnd=${String(output.isEnd)}）${top ? `：${top}` : ''}`;
    },
  });
}
