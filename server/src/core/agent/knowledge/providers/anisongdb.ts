/**
 * AnisongDB（anisongdb.com，MIT）：
 * - `/api/season_request` 按季度拿 OP/ED（主数据源）
 * - `/api/search_request` 按歌名/艺人搜索动画歌曲
 * - `/api/database_stats` 查 songs_by_season，用于"当前季尚未收录"时回退
 *
 * API 是社区维护的公开接口，做 500ms 串行限流 + 磁盘缓存；失败只返回 error。
 */
import type { ProviderResult, ProviderSongHit, SeasonAnime, SeasonTheme } from '../types.js';
import { normalizeKbText } from '../normalize.js';
import { seasonOrder } from '../season.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const BASE = 'https://anisongdb.com';
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;
const STATS_TTL = 24 * 60 * 60 * 1000;

interface AnisongdbSong {
  annId: number;
  animeENName?: string;
  animeJPName?: string;
  animeAltName?: string[];
  linked_ids?: {
    myanimelist?: number | null;
    anilist?: number | null;
  };
  songType?: string;
  songName?: string;
  songArtist?: string;
  animeVintage?: string | null;
}

interface AnisongdbStats {
  songs_by_season?: Record<string, number>;
}

export interface AnisongdbClient {
  season(label: string): Promise<ProviderResult<SeasonAnime>>;
  latestSeason(requested?: string): Promise<string | null>;
  searchSongs(query: string, limit?: number): Promise<ProviderResult<ProviderSongHit>>;
}

function seasonFilters(): Record<string, unknown> {
  return {
    song_types: ['opening', 'ending'],
    broadcasts: ['normal'],
    song_categories: ['standard'],
    anime_types: ['tv', 'movie', 'ova', 'ona', 'special', 'other'],
  };
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/** 把 season_request 的逐曲行聚合成动画 + 主题列表。 */
export function mapAnisongdbSeason(songs: AnisongdbSong[]): SeasonAnime[] {
  const groups = new Map<string, SeasonAnime & { seen: Set<string> }>();
  for (const song of songs) {
    // 真实响应的 songType 是 "Opening 1" / "Ending 2" / "Insert 1"，不是裸枚举。
    const rawType = (song.songType ?? '').trim().toLowerCase();
    const type = rawType.startsWith('opening')
      ? 'opening'
      : rawType.startsWith('ending')
        ? 'ending'
        : null;
    if (!type) continue;
    const title = (song.songName ?? '').trim();
    const artist = (song.songArtist ?? '').trim();
    if (!title) continue;
    const malId = song.linked_ids?.myanimelist ?? undefined;
    const anilistId = song.linked_ids?.anilist ?? undefined;
    const key = malId
      ? `mal:${malId}`
      : `name:${normalizeKbText(song.animeJPName ?? song.animeENName ?? '')}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        title: {
          ...(song.animeJPName ? { ja: song.animeJPName } : {}),
          ...(song.animeENName ? { en: song.animeENName } : {}),
        },
        aliases: [],
        ...(malId ? { malId } : {}),
        ...(anilistId ? { anilistId } : {}),
        themes: [],
        seen: new Set(),
      };
      groups.set(key, group);
    }
    group.aliases = unique([...group.aliases, ...(song.animeAltName ?? [])]);
    const themeKey = `${type}|${normalizeKbText(title)}|${normalizeKbText(artist)}`;
    if (group.seen.has(themeKey)) continue;
    group.seen.add(themeKey);
    const theme: SeasonTheme = { type, title, artist };
    group.themes.push(theme);
  }
  return [...groups.values()]
    .filter((group) => group.themes.length > 0)
    .map(({ seen: _seen, ...anime }) => anime);
}

/** search_request 的 SongEntry → 轻量歌曲命中。 */
export function mapAnisongdbSearch(songs: AnisongdbSong[], limit: number): ProviderSongHit[] {
  const seen = new Set<string>();
  const out: ProviderSongHit[] = [];
  for (const song of songs) {
    const title = (song.songName ?? '').trim();
    const artist = (song.songArtist ?? '').trim();
    if (!title) continue;
    const key = `${normalizeKbText(title)}|${normalizeKbText(artist)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      source: 'anisongdb',
      title,
      artist,
      aliases: [],
      ...(song.animeENName || song.animeJPName
        ? { note: song.animeJPName ?? song.animeENName }
        : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function createAnisongdbClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ttlMs?: number;
}): AnisongdbClient {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL;
  const http = createHttpClient({
    baseUrl: BASE,
    timeoutMs,
    minIntervalMs: 500,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function season(label: string): Promise<ProviderResult<SeasonAnime>> {
    const cacheKey = `anisongdb:season:${label}`;
    const cached = options.cache.get<SeasonAnime[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const data = await http.json<AnisongdbSong[]>('/api/season_request', {
        method: 'POST',
        body: {
          season: label,
          ignore_duplicate: true,
          filters: seasonFilters(),
        },
      });
      const items = mapAnisongdbSeason(data);
      // 空季度不写缓存：新番数据是滚动补录的，7 天空缓存会让整季一直看不到。
      if (items.length > 0) options.cache.set(cacheKey, items, ttlMs);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function latestSeason(requested?: string): Promise<string | null> {
    const cacheKey = 'anisongdb:stats';
    let stats = options.cache.get<AnisongdbStats>(cacheKey);
    if (!stats) {
      try {
        stats = await http.json<AnisongdbStats>('/api/database_stats');
        options.cache.set(cacheKey, stats, Math.min(ttlMs, STATS_TTL));
      } catch {
        return null;
      }
    }
    const labels = Object.keys(stats.songs_by_season ?? {}).filter((label) => (stats!.songs_by_season?.[label] ?? 0) > 0);
    if (labels.length === 0) return null;
    const max = requested ? seasonOrder(requested) : Number.POSITIVE_INFINITY;
    const candidates = labels
      .map((label) => ({ label, order: seasonOrder(label) }))
      .filter((entry) => entry.order <= max)
      .sort((a, b) => b.order - a.order);
    return candidates[0]?.label ?? null;
  }

  async function searchSongs(query: string, limit = 5): Promise<ProviderResult<ProviderSongHit>> {
    const cacheKey = `anisongdb:search:${normalizeKbText(query)}:${limit}`;
    const cached = options.cache.get<ProviderSongHit[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const data = await http.json<AnisongdbSong[]>('/api/search_request', {
        method: 'POST',
        body: {
          song_name_search_filter: { search: query, partial_match: true, match_case: false },
          artist_search_filter: {
            search: query,
            partial_match: true,
            match_case: false,
            group_granularity: 0,
            max_other_artist: 99,
          },
          and_logic: false,
          ignore_duplicate: true,
          filters: seasonFilters(),
        },
      });
      const items = mapAnisongdbSearch(data, limit);
      options.cache.set(cacheKey, items, ttlMs);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { season, latestSeason, searchSongs };
}
