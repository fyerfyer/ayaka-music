/**
 * search_artists：按关键词找歌手 / UP 主 / 播客频道容器。
 * 与 search_music 分开：ArtistItem 没有 title/artist，不能混进音乐条目；拿到结果后
 * 再用 get_artist_works 展开作品。用于“某类唱见/某位 UP 主/播客频道”的发现型查询。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import { READ_TOOL_CACHE_TTL_MS, slimArtistItemSchema } from './shared.js';

export interface SearchArtistsDeps {
  searchAll(
    query: string,
    page: number,
    type: SearchType,
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
}

const MAX_ARTISTS = 15;

export function createSearchArtistsTool(deps: SearchArtistsDeps) {
  return createTool({
    id: 'search_artists',
    description:
      '按关键词搜索歌手 / 视频创作者 / 播客频道容器，返回 artists（platform/id/name/fans/description/worksCount）。' +
      '用于“找某类唱见/某位创作者/某位歌手/播客频道”，拿到 platform/id/name 后再用 get_artist_works 展开作品。' +
      '只想找歌曲本身时用 search_music，不要用本工具。',
    inputSchema: z.object({
      query: z.string().min(1).describe('歌手名/UP 主名/频道名/类别描述'),
      platforms: z.array(z.string()).optional().describe('限定平台，缺省全部'),
      page: z.number().int().min(1).default(1),
      limit: z.number().int().min(1).max(MAX_ARTISTS).default(10),
    }),
    outputSchema: z.object({
      artists: z.array(slimArtistItemSchema),
      truncated: z.boolean(),
      nextPage: z.number().int().min(2).optional(),
      sourceCounts: z.record(z.string(), z.number()),
      sourceErrors: z.record(z.string(), z.string()),
      error: z.string().optional(),
    }),
    maxOutputBytes: 6 * 1024,
    cacheTtlMs: READ_TOOL_CACHE_TTL_MS,
    execute: async (input, options: { abortSignal?: AbortSignal } = {}) => {
      try {
        const res = await deps.searchAll(input.query, input.page, 'artist', input.platforms, {
          limit: input.limit,
          includeTail: false,
          profile: 'agent',
          ...(options.abortSignal ? { signal: options.abortSignal } : {}),
        });
        const artists = res.containers.slice(0, input.limit).map((artist) => ({
          platform: artist.platform,
          id: artist.id,
          name: artist.name,
          ...(artist.avatar ? { avatar: artist.avatar } : {}),
          ...(artist.fans !== undefined ? { fans: artist.fans } : {}),
          ...(artist.description ? { description: artist.description } : {}),
          ...(artist.worksCount !== undefined ? { worksCount: artist.worksCount } : {}),
          ...(artist.aliases ? { aliases: artist.aliases } : {}),
          ...(artist.ownerName ? { ownerName: artist.ownerName } : {}),
          ...(artist.kind ? { kind: artist.kind } : {}),
          ...(artist.verified ? { verified: true } : {}),
        }));
        const sourceErrors: Record<string, string> = {};
        let hasMorePages = false;
        for (const source of res.sources) {
          if (source.status !== 'ok' && source.error) sourceErrors[source.platform] = source.error;
          if (source.status === 'ok' && source.isEnd === false) hasMorePages = true;
        }
        const truncated = res.availableCount > artists.length || hasMorePages;
        return {
          artists,
          truncated,
          ...(truncated ? { nextPage: input.page + 1 } : {}),
          sourceCounts: res.sourceCounts ?? {},
          sourceErrors,
        };
      } catch (err) {
        return {
          artists: [],
          truncated: false,
          sourceCounts: {},
          sourceErrors: {},
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    toModelOutput: ({ output }) => {
      const lines = output.artists
        .slice(0, MAX_ARTISTS)
        .map((artist, i) => {
          const fans = artist.fans !== undefined ? `，${artist.fans} 粉丝` : '';
          const works = artist.worksCount !== undefined ? `，${artist.worksCount} 作品` : '';
          const kind =
            artist.kind === 'artist'
              ? '，歌手账号'
              : artist.kind === 'up'
                ? '，UP 主'
                : artist.kind === 'podcast_channel'
                  ? '，播客频道'
                  : '';
          const aliases = artist.aliases?.length
            ? `，别名：${artist.aliases.slice(0, 3).join('/')}`
            : '';
          return `${i + 1}. [${artist.platform}/${artist.id}] ${artist.name}${kind}${fans}${works}${aliases}`;
        })
        .join('\n');
      return {
        type: 'text',
        value:
          `共 ${output.artists.length} 位${output.truncated ? '（还有更多，可传 page）' : ''}` +
          (lines ? `\n${lines}` : '') +
          (Object.keys(output.sourceErrors).length > 0
            ? `\n源错误：${JSON.stringify(output.sourceErrors)}`
            : '') +
          (output.error ? `\n${output.error}` : ''),
      };
    },
    summarize: (output) => {
      const top = output.artists
        .slice(0, 3)
        .map((artist) => `${artist.name} [${artist.platform}/${artist.id}]`)
        .join('、');
      return `歌手/频道 ${output.artists.length} 个${top ? `：${top}` : ''}`;
    },
  });
}
