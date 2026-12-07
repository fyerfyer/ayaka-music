/**
 * AniList GraphQL：季番列表、动画搜索、idMal/synonyms/热度。
 * 当前 AniList 限流较低（文档标注 30 req/min），这里 2s 串行 + 7 天缓存。
 */
import type { ProviderAnimeHit, ProviderResult, SeasonName } from '../types.js';
import { normalizeKbText } from '../normalize.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const ENDPOINT = 'https://graphql.anilist.co';
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;

const MEDIA_FIELDS = `
  id
  idMal
  popularity
  siteUrl
  genres
  synonyms
  title { romaji english native }
`;

const SEASON_QUERY = `
  query ($season: MediaSeason, $year: Int, $perPage: Int) {
    Page(page: 1, perPage: $perPage) {
      media(season: $season, seasonYear: $year, type: ANIME, sort: POPULARITY_DESC, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

const SEARCH_QUERY = `
  query ($search: String, $perPage: Int) {
    Page(page: 1, perPage: $perPage) {
      media(search: $search, type: ANIME, sort: SEARCH_MATCH, isAdult: false) {
        ${MEDIA_FIELDS}
      }
    }
  }
`;

interface AniListMedia {
  id: number;
  idMal?: number | null;
  popularity?: number | null;
  siteUrl?: string | null;
  genres?: string[] | null;
  synonyms?: string[] | null;
  title?: {
    romaji?: string | null;
    english?: string | null;
    native?: string | null;
  } | null;
}

interface AniListResponse {
  data?: {
    Page?: {
      media?: AniListMedia[] | null;
    } | null;
  } | null;
  errors?: Array<{ message?: string }>;
}

export function mapAnilistMedia(media: AniListMedia[] | null | undefined): ProviderAnimeHit[] {
  return (media ?? [])
    .map((item) => {
      const title = {
        ...(item.title?.native ? { ja: item.title.native } : {}),
        ...(item.title?.english ? { en: item.title.english } : {}),
        ...(item.title?.romaji ? { romaji: item.title.romaji } : {}),
      };
      const aliases = [
        ...(item.title?.native ? [item.title.native] : []),
        ...(item.title?.english ? [item.title.english] : []),
        ...(item.title?.romaji ? [item.title.romaji] : []),
        ...(item.synonyms ?? []),
      ];
      return {
        source: 'anilist' as const,
        id: item.id,
        ...(item.idMal != null ? { idMal: item.idMal } : {}),
        title,
        aliases: [...new Set(aliases.filter(Boolean))],
        ...(item.popularity != null ? { popularity: item.popularity } : {}),
        ...(item.siteUrl ? { siteUrl: item.siteUrl } : {}),
        genres: item.genres ?? [],
      };
    })
    .filter((item) => Object.keys(item.title).length > 0);
}

export interface AnilistClient {
  season(year: number, season: SeasonName, limit?: number): Promise<ProviderResult<ProviderAnimeHit>>;
  searchAnime(query: string, limit?: number): Promise<ProviderResult<ProviderAnimeHit>>;
}

export function createAnilistClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ttlMs?: number;
}): AnilistClient {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL;
  const http = createHttpClient({
    baseUrl: ENDPOINT,
    timeoutMs,
    minIntervalMs: 2_000,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function graphql(query: string, variables: Record<string, unknown>): Promise<ProviderAnimeHit[]> {
    const data = await http.json<AniListResponse>('/', {
      method: 'POST',
      body: { query, variables },
    });
    if (data.errors?.length) {
      throw new Error(`AniList: ${data.errors.map((err) => err.message ?? 'unknown').join('; ')}`);
    }
    return mapAnilistMedia(data.data?.Page?.media);
  }

  async function season(
    year: number,
    seasonName: SeasonName,
    limit = 30,
  ): Promise<ProviderResult<ProviderAnimeHit>> {
    const perPage = Math.max(1, Math.min(limit, 50));
    const cacheKey = `anilist:season:${year}:${seasonName}:${perPage}`;
    const cached = options.cache.get<ProviderAnimeHit[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const items = await graphql(SEASON_QUERY, {
        season: seasonName.toUpperCase(),
        year,
        perPage,
      });
      options.cache.set(cacheKey, items, ttlMs);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function searchAnime(query: string, limit = 5): Promise<ProviderResult<ProviderAnimeHit>> {
    const perPage = Math.max(1, Math.min(limit, 20));
    const cacheKey = `anilist:search:${normalizeKbText(query)}:${perPage}`;
    const cached = options.cache.get<ProviderAnimeHit[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const items = await graphql(SEARCH_QUERY, { search: query, perPage });
      options.cache.set(cacheKey, items, ttlMs);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { season, searchAnime };
}
