/**
 * 季番发现编排：AnisongDB 主题主源 + AniList 热度合并，AnisongDB 空/失败时
 * AniList + MAL 页面兜底。纯编排，不依赖 KnowledgeService。
 */
import {
  currentSeason,
  mergeSeasonData,
  parseSeasonLabel,
  seasonAnimeFromAnilist,
  seasonLabel,
} from './season.js';
import type { KnowledgeProviders } from './providers/index.js';
import type {
  ProviderAnimeHit,
  ProviderResult,
  SeasonAnime,
  SeasonAnimeOutput,
  SeasonDiscoveryInput,
  SeasonDiscoveryResult,
} from './types.js';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function filterThemes(anime: SeasonAnime[], types: Array<'opening' | 'ending'>): SeasonAnimeOutput[] {
  const allowed = new Set(types);
  return anime
    .map((item) => {
      const themes = item.themes.filter((theme) => allowed.has(theme.type)).slice(0, 8);
      return {
        ...item,
        themes,
        searchQueries: [
          ...new Set(
            themes
              .map((theme) => `${theme.title} ${theme.artist}`.trim())
              .filter(Boolean),
          ),
        ].slice(0, 8),
      };
    })
    .filter((item) => item.themes.length > 0);
}

export async function discoverSeason(
  providers: KnowledgeProviders | null,
  externalEnabled: boolean,
  input: SeasonDiscoveryInput = {},
): Promise<SeasonDiscoveryResult> {
  const now = new Date();
  const fallback = currentSeason(now);
  const year = input.year ?? fallback.year;
  const season = input.season ?? fallback.season;
  const requestedSeason = seasonLabel(year, season);
  const limit = clamp(input.limit ?? 20, 1, 30);
  const types =
    input.types && input.types.length > 0
      ? input.types
      : (['opening', 'ending'] as Array<'opening' | 'ending'>);
  const errors: string[] = [];

  if (!externalEnabled || (!providers?.anisongdb && !providers?.anilist)) {
    return {
      requestedSeason,
      resolvedSeason: requestedSeason,
      source: 'none',
      anime: [],
      errors,
      fallbackHint: '外部元数据查询未启用；可用 web_search 搜季番 OP/ED 线索，再用 search_music 验证。',
    };
  }

  let resolvedSeason = requestedSeason;
  let note: string | undefined;
  if (providers.anisongdb) {
    const available = await providers.anisongdb.latestSeason(requestedSeason);
    if (available && available !== requestedSeason) {
      resolvedSeason = available;
      note = `AnisongDB 尚未收录 ${requestedSeason}，已回退到最近有数据的 ${available}。`;
    }
  }
  const resolved = parseSeasonLabel(resolvedSeason) ?? { year, season };

  const [anisongResult, anilistResult] = await Promise.all([
    providers.anisongdb
      ? providers.anisongdb.season(resolvedSeason)
      : Promise.resolve<ProviderResult<SeasonAnime>>({ items: [] }),
    providers.anilist
      ? providers.anilist.season(resolved.year, resolved.season, 50)
      : Promise.resolve<ProviderResult<ProviderAnimeHit>>({ items: [] }),
  ]);
  if (anisongResult.error) errors.push(`AniSongDB: ${anisongResult.error}`);
  if (anilistResult.error) errors.push(`AniList: ${anilistResult.error}`);

  let anime: SeasonAnimeOutput[] = [];
  let source: SeasonDiscoveryResult['source'] = 'none';
  if (anisongResult.items.length > 0) {
    const filtered = filterThemes(anisongResult.items, types);
    anime = mergeSeasonData(filtered, anilistResult.items, limit);
    if (anime.length > 0) source = 'anisongdb';
  }

  if (anime.length === 0 && anilistResult.items.length > 0 && providers.mal) {
    const candidates = anilistResult.items
      .filter((item) => item.idMal)
      .slice(0, Math.min(limit, 10));
    const rows: SeasonAnimeOutput[] = [];
    for (const item of candidates) {
      const themes = await providers.mal.themes(item.idMal!);
      if (themes.error) {
        if (errors.length < 5) errors.push(`MAL ${item.idMal}: ${themes.error}`);
        continue;
      }
      const filtered = themes.items.filter((theme) => types.includes(theme.type));
      if (filtered.length === 0) continue;
      rows.push(seasonAnimeFromAnilist(item, filtered));
    }
    if (rows.length > 0) {
      anime = rows.slice(0, limit);
      source = 'anilist+mal';
    }
  }

  if (anime.length === 0) {
    return {
      requestedSeason,
      resolvedSeason,
      source: 'none',
      anime: [],
      errors,
      ...(note ? { note } : {}),
      fallbackHint:
        '外部 provider 未返回可用主题；可用 web_search 搜「<季度> 新番 OP ED」取线索，再用 search_music 验证。',
    };
  }

  return {
    requestedSeason,
    resolvedSeason,
    source,
    anime,
    errors,
    ...(note ? { note } : {}),
  };
}
