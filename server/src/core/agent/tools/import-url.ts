/**
 * import_url 工具：解析用户给出的链接（歌单 URL、BV 号、播客电台链接等）为条目列表。
 * 经 PluginManager.importFromUrl（逐个插件尝试 resolveUrl / importPlaylist）。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import {
  ARTIST_WORKS_MAX_ITEMS,
  READ_TOOL_CACHE_TTL_MS,
  formatSlimItemsForModel,
  slimMusicItem,
  slimMusicItemSchema,
} from './shared.js';

export interface ImportUrlDeps {
  importFromUrl(url: string): Promise<{ platform: string; items: MusicItem[] } | null>;
}

export function createImportUrlTool(deps: ImportUrlDeps) {
  return createTool({
    id: 'import_url',
    cacheTtlMs: READ_TOOL_CACHE_TTL_MS,
    description:
      '解析用户给出的链接（歌单 URL、BV 号、播客电台链接等）为条目列表；返回 platform/items/error。' +
      '只在用户明确给出链接时使用；普通关键词搜索用 search_music。解析失败时如实告知，不要猜条目 id。',
    inputSchema: z.object({ url: z.string().min(1) }),
    outputSchema: z.object({
      platform: z.string().optional(),
      items: z.array(slimMusicItemSchema),
      error: z.string().optional(),
    }),
    execute: async (input) => {
      try {
        const res = await deps.importFromUrl(input.url);
        if (!res) return { items: [], error: '没有插件能解析该链接' };
        return { platform: res.platform, items: res.items.slice(0, ARTIST_WORKS_MAX_ITEMS).map(slimMusicItem) };
      } catch (err) {
        return { items: [], error: err instanceof Error ? err.message : String(err) };
      }
    },
    toModelOutput: ({ output }) => ({
      type: 'text',
      value:
        output.error
          ? output.error
          : `来自 ${output.platform ?? '未知平台'}，共 ${output.items.length} 条\n` +
            formatSlimItemsForModel(output.items, ARTIST_WORKS_MAX_ITEMS),
    }),
    summarize: (output) =>
      output.error
        ? `链接导入失败：${output.error}`
        : `链接导入：${output.platform ?? '未知平台'} 共 ${output.items.length} 条`,
  });
}
