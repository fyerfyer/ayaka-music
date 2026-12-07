/**
 * 季番发现的纯逻辑：季度标签、季度回退、AnisongDB 与 AniList 的合并排序。
 *
 * AnisongDB 提供 OP/ED 与动画标题；AniList 提供热度、synonyms、idMal。
 * 两边按 MAL id / 归一化标题匹配，AniList 命中时用热度排序；失败时保留
 * AnisongDB 原始顺序。
 */
import type {
  ProviderAnimeHit,
  SeasonAnime,
  SeasonAnimeOutput,
  SeasonName,
  SeasonTheme,
} from './types.js';
import { normalizeKbText } from './normalize.js';

export const SEASON_NAMES: readonly SeasonName[] = ['winter', 'spring', 'summer', 'fall'];

export function currentSeason(now = new Date()): { year: number; season: SeasonName } {
  const month = now.getMonth() + 1;
  const season: SeasonName = month <= 3 ? 'winter' : month <= 6 ? 'spring' : month <= 9 ? 'summer' : 'fall';
  return { year: now.getFullYear(), season };
}

export function seasonLabel(year: number, season: SeasonName): string {
  const title = season.charAt(0).toUpperCase() + season.slice(1);
  return `${title} ${year}`;
}

export function parseSeasonLabel(label: string): { year: number; season: SeasonName } | null {
  const match = label.trim().match(/^(Winter|Spring|Summer|Fall)\s+(\d{4})$/i);
  if (!match) return null;
  const season = match[1]!.toLowerCase() as SeasonName;
  return { year: Number(match[2]), season };
}

/** 用于比较季度先后：year*4 + season index。 */
export function seasonOrder(label: string): number {
  const parsed = parseSeasonLabel(label);
  if (!parsed) return Number.NEGATIVE_INFINITY;
  return parsed.year * 4 + SEASON_NAMES.indexOf(parsed.season);
}

export function previousSeason(year: number, season: SeasonName): { year: number; season: SeasonName } {
  const index = SEASON_NAMES.indexOf(season);
  if (index > 0) return { year, season: SEASON_NAMES[index - 1]! };
  return { year: year - 1, season: 'fall' };
}

export function themeSearchQueries(themes: SeasonTheme[], animeTitle?: string): string[] {
  const queries = themes.map((theme) => `${theme.title} ${theme.artist}`.trim());
  if (animeTitle) {
    const types = new Set(themes.map((theme) => theme.type));
    if (types.has('opening')) queries.push(`${animeTitle} OP`);
    if (types.has('ending')) queries.push(`${animeTitle} ED`);
  }
  return [...new Set(queries.filter(Boolean))].slice(0, 8);
}

function animeNames(anime: SeasonAnime): string[] {
  return [anime.title.ja, anime.title.en, anime.title.romaji, ...anime.aliases].filter(
    (name): name is string => Boolean(name),
  );
}

function indexedAnime(hit: ProviderAnimeHit): Array<[string, ProviderAnimeHit]> {
  const names = [hit.title.ja, hit.title.en, hit.title.romaji, ...hit.aliases].filter(
    (name): name is string => Boolean(name),
  );
  return names.map((name) => [normalizeKbText(name), hit]);
}

/** 合并 AnisongDB 主题与 AniList 元数据；AniList 命中时按 popularity 排序。 */
export function mergeSeasonData(
  anisongdb: SeasonAnime[],
  anilist: ProviderAnimeHit[],
  limit: number,
): SeasonAnimeOutput[] {
  const byMal = new Map<number, ProviderAnimeHit>();
  const byName = new Map<string, ProviderAnimeHit>();
  for (const hit of anilist) {
    if (hit.idMal) byMal.set(hit.idMal, hit);
    for (const [name, entry] of indexedAnime(hit)) {
      if (!byName.has(name)) byName.set(name, entry);
    }
  }

  const rows = anisongdb.map((anime, index) => {
    let match = anime.malId ? byMal.get(anime.malId) : undefined;
    if (!match) {
      for (const name of animeNames(anime)) {
        const found = byName.get(normalizeKbText(name));
        if (found) {
          match = found;
          break;
        }
      }
    }
    const merged: SeasonAnimeOutput = {
      ...anime,
      aliases: [...new Set([...anime.aliases, ...(match?.aliases ?? [])])],
      ...(match?.id ? { anilistId: anime.anilistId ?? match.id } : {}),
      ...(match?.idMal ? { malId: anime.malId ?? match.idMal } : {}),
      ...(match?.popularity !== undefined ? { popularity: match.popularity } : {}),
      title: {
        ...(anime.title.ja ?? match?.title.ja ? { ja: anime.title.ja ?? match?.title.ja } : {}),
        ...(anime.title.en ?? match?.title.en ? { en: anime.title.en ?? match?.title.en } : {}),
        ...(anime.title.romaji ?? match?.title.romaji
          ? { romaji: anime.title.romaji ?? match?.title.romaji }
          : {}),
      },
      searchQueries: themeSearchQueries(anime.themes, anime.title.ja ?? anime.title.en),
    };
    return { merged, index };
  });

  rows.sort((a, b) => {
    const pa = a.merged.popularity ?? -1;
    const pb = b.merged.popularity ?? -1;
    if (pa !== pb) return pb - pa;
    return a.index - b.index;
  });
  return rows.slice(0, Math.max(1, limit)).map((row) => row.merged);
}

/** AniList + MAL 兜底：把 AniList 条目和 MAL 解析出的主题拼成 SeasonAnime。 */
export function seasonAnimeFromAnilist(
  hit: ProviderAnimeHit,
  themes: SeasonTheme[],
): SeasonAnimeOutput {
  return {
    title: hit.title,
    aliases: hit.aliases,
    ...(hit.id !== undefined ? { anilistId: hit.id } : {}),
    ...(hit.idMal !== undefined ? { malId: hit.idMal } : {}),
    ...(hit.popularity !== undefined ? { popularity: hit.popularity } : {}),
    themes,
    searchQueries: themeSearchQueries(themes, hit.title.ja ?? hit.title.en),
  };
}
