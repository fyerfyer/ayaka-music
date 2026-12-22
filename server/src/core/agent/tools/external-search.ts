/**
 * external_search：显式查询外部知识源。
 *
 * sources 由 Agent 按当前领域 Skill / 任务需要决定（最多 2 个，并行）；
 * 工具只做参数校验、调用与紧凑输出，不做“看到 anime 就查 AniList”的自动路由。
 * season/themes 模式把季番/主题数据归一后返回，合并策略由 music-domains/anime Skill 驱动。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import type {
  ExternalSearchRequest,
  ExternalSearchResponse,
  ExternalSearchSource,
  ExternalSeasonSource,
} from '../knowledge/types.js';

const sourceSchema = z.enum([
  'anilist',
  'anisongdb',
  'musicbrainz',
  'llwiki',
  'utaitedb',
  'mal',
]);

const inputSchema = z.object({
  mode: z.enum(['search', 'season', 'themes']).default('search'),
  query: z.string().optional().describe('search 模式的检索词'),
  sources: z
    .array(sourceSchema)
    .min(1)
    .max(2)
    .describe('外部源；search 可用 anilist/anisongdb/musicbrainz/llwiki/utaitedb；season 用 anisongdb/anilist；themes 只用 mal'),
  kind: z
    .enum(['artist', 'song', 'anime'])
    .optional()
    .describe('search 模式的目标类型；utaitedb 用 song 时查歌曲，否则查艺人'),
  year: z.number().int().min(1900).max(2200).optional().describe('season 模式：年份'),
  season: z
    .enum(['winter', 'spring', 'summer', 'fall'])
    .optional()
    .describe('season 模式：季度'),
  types: z
    .array(z.enum(['opening', 'ending']))
    .optional()
    .describe('season 模式：要保留的主题类型，默认 OP+ED'),
  malId: z.number().int().positive().optional().describe('themes 模式：MAL 动画 id'),
  limit: z.number().int().min(1).max(30).optional(),
});

const themeSchema = z.object({
  type: z.enum(['opening', 'ending']),
  title: z.string(),
  artist: z.string(),
  episode: z.string().optional(),
});

export interface ExternalSearchDeps {
  knowledge: {
    externalSearch(input: ExternalSearchRequest): Promise<ExternalSearchResponse>;
  };
}

function invalid(mode: 'search' | 'season' | 'themes', message: string): ExternalSearchResponse {
  return { mode, sources: [], errors: { input: message } };
}

export function createExternalSearchTool(deps: ExternalSearchDeps) {
  return createTool({
    id: 'external_search',
    description:
      '显式查询外部知识源（AniList / AnisongDB / MusicBrainz / LLWiki / UtaiteDB / MAL）。' +
      'sources 由当前领域 Skill / 任务需要决定，最多 2 个并行；工具不做自动 provider 路由。' +
      'mode=search 用 query 查实体/歌曲/动画；mode=season 用 year/season 查 AnisongDB 主题 + AniList 热度/idMal；' +
      'mode=themes 用 malId 取 MAL 的 OP/ED 兜底。外部结果只是线索，推荐前必须用 search_music 验证。',
    inputSchema,
    outputSchema: z.object({
      mode: z.enum(['search', 'season', 'themes']),
      query: z.string().optional(),
      sources: z.array(z.string()),
      matches: z.array(z.unknown()).optional(),
      season: z.unknown().optional(),
      themes: z.array(themeSchema).optional(),
      errors: z.record(z.string(), z.string()),
      notes: z.string().optional(),
    }),
    timeoutMs: 30_000,
    cacheTtlMs: 10 * 60_000,
    maxOutputBytes: 8 * 1024,
    execute: async (input) => {
      const mode = input.mode;
      if (mode === 'search') {
        if (!input.query?.trim()) return invalid(mode, 'search 模式需要 query');
        if (input.sources.includes('mal')) return invalid(mode, 'search 模式不支持 mal');
        return deps.knowledge.externalSearch({
          mode: 'search',
          query: input.query,
          sources: input.sources as ExternalSearchSource[],
          ...(input.kind ? { kind: input.kind } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        });
      }
      if (mode === 'season') {
        if (input.sources.some((source) => source !== 'anisongdb' && source !== 'anilist')) {
          return invalid(mode, 'season 模式只支持 anisongdb / anilist');
        }
        return deps.knowledge.externalSearch({
          mode: 'season',
          sources: input.sources as ExternalSeasonSource[],
          ...(input.year ? { year: input.year } : {}),
          ...(input.season ? { season: input.season } : {}),
          ...(input.types ? { types: input.types } : {}),
          ...(input.limit ? { limit: input.limit } : {}),
        });
      }
      if (input.sources.length !== 1 || input.sources[0] !== 'mal') {
        return invalid(mode, 'themes 模式只支持 sources=[mal]');
      }
      if (!input.malId) return invalid(mode, 'themes 模式需要 malId');
      return deps.knowledge.externalSearch({ mode: 'themes', malId: input.malId });
    },
    toModelOutput: ({ output }) => {
      if (output.mode === 'search') {
        const lines = (output.matches ?? []).slice(0, 10).map((match, index) => {
          const value = match as {
            source?: string;
            name?: string;
            type?: string;
            aliases?: string[];
            matchedWorks?: Array<{ title: string }>;
          };
          const aliases = value.aliases?.length ? `；别名：${value.aliases.slice(0, 4).join(' / ')}` : '';
          const works = value.matchedWorks?.length
            ? `；作品：${value.matchedWorks.slice(0, 3).map((work) => work.title).join('、')}`
            : '';
          return `${index + 1}. [${value.source ?? '?'}] ${value.name ?? '?'}（${value.type ?? '?'}）${aliases}${works}`;
        });
        return {
          type: 'text',
          value: [
            `外部搜索：${output.query ?? ''}（${output.sources.join(', ')}）`,
            ...lines,
            output.notes ?? '',
            Object.keys(output.errors).length > 0 ? `错误：${JSON.stringify(output.errors)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      }

      if (output.mode === 'season') {
        const season = output.season as
          | {
              requestedSeason?: string;
              resolvedSeason?: string;
              note?: string;
              anisongdb?: Array<{
                title?: Record<string, string>;
                themes?: Array<{ type: string; title: string; artist: string }>;
              }>;
              anilist?: Array<{
                title?: Record<string, string>;
                popularity?: number;
                idMal?: number;
              }>;
            }
          | undefined;
        const titleOf = (title?: Record<string, string>): string =>
          title?.ja ?? title?.en ?? title?.romaji ?? '未命名动画';
        const anisongLines = (season?.anisongdb ?? []).slice(0, 12).map((anime, index) => {
          const themes = (anime.themes ?? [])
            .slice(0, 3)
            .map((theme) => `${theme.type === 'opening' ? 'OP' : 'ED'}「${theme.title}」${theme.artist}`)
            .join('；');
          return `${index + 1}. ${titleOf(anime.title)}${themes ? `：${themes}` : ''}`;
        });
        const anilistLines = (season?.anilist ?? []).slice(0, 12).map((anime, index) => {
          return `${index + 1}. ${titleOf(anime.title)}（热度 ${anime.popularity ?? '-'}，MAL ${anime.idMal ?? '-'}）`;
        });
        return {
          type: 'text',
          value: [
            `季番：${season?.resolvedSeason ?? season?.requestedSeason ?? '-'}`,
            season?.note ?? '',
            anisongLines.length > 0 ? `AnisongDB 主题：\n${anisongLines.join('\n')}` : '',
            anilistLines.length > 0 ? `AniList 热度：\n${anilistLines.join('\n')}` : '',
            output.notes ?? '',
            Object.keys(output.errors).length > 0 ? `错误：${JSON.stringify(output.errors)}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
        };
      }

      const themes = (output.themes ?? [])
        .slice(0, 20)
        .map((theme, index) => `${index + 1}. ${theme.type === 'opening' ? 'OP' : 'ED'}「${theme.title}」${theme.artist}`);
      return {
        type: 'text',
        value: [
          'MAL 主题：',
          ...themes,
          output.notes ?? '',
          Object.keys(output.errors).length > 0 ? `错误：${JSON.stringify(output.errors)}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) => {
      const sourceLabel = output.sources.join(',');
      if (output.mode === 'search') {
        const matches = output.matches ?? [];
        const top = matches
          .slice(0, 3)
          .map((match) => (match as { name?: string }).name ?? '?')
          .join('、');
        return `外部搜索 search/${sourceLabel}：${matches.length} 条匹配${top ? `（${top}）` : ''}`;
      }
      if (output.mode === 'season') {
        const season = output.season as
          | {
              anisongdb?: Array<{ title?: Record<string, string> }>;
              anilist?: Array<{ title?: Record<string, string> }>;
            }
          | undefined;
        const titleOf = (title?: Record<string, string>): string =>
          title?.ja ?? title?.en ?? title?.romaji ?? '未命名动画';
        const names = [
          ...(season?.anisongdb ?? []).map((anime) => titleOf(anime.title)),
          ...(season?.anilist ?? []).map((anime) => titleOf(anime.title)),
        ];
        const top = names.slice(0, 3).join('、');
        return `外部搜索 season/${sourceLabel}：${names.length} 条匹配${top ? `（${top}）` : ''}`;
      }
      const themes = output.themes ?? [];
      const top = themes.slice(0, 3).map((theme) => theme.title).join('、');
      return `外部搜索 themes/${sourceLabel}：${themes.length} 条主题${top ? `（${top}）` : ''}`;
    },
  });
}
