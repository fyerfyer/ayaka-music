/**
 * UtaiteDB（VocaDB 同源，utaitedb.net）：女性唱见/虚拟歌手的别名与歌曲。
 * VocaDB 主站被 Cloudflare 403；UtaiteDB 实测可用。返回 HTML 挑战页时按 JSON 解析失败降级。
 */
import type { ProviderArtistHit, ProviderResult, ProviderSongHit } from '../types.js';
import { normalizeKbText } from '../normalize.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const BASE = 'https://utaitedb.net/api';
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;

interface UtaiteName {
  language?: string;
  value?: string;
}

interface UtaiteArtist {
  id?: number;
  name?: string;
  defaultName?: string;
  artistType?: string;
  names?: UtaiteName[];
}

interface UtaiteSong {
  id?: number;
  name?: string;
  artistString?: string;
  publishDate?: string | null;
  names?: UtaiteName[];
}

interface UtaiteResponse<T> {
  items?: T[];
}

export function mapUtaitedbArtists(data: UtaiteResponse<UtaiteArtist> | null | undefined, limit: number): ProviderArtistHit[] {
  return (data?.items ?? [])
    .slice(0, limit)
    .map((artist) => {
      const name = artist.name ?? artist.defaultName ?? '';
      const aliases = (artist.names ?? [])
        .map((entry) => entry.value ?? '')
        .filter((value) => value.length > 0 && value !== name);
      return {
        source: 'utaitedb' as const,
        name,
        aliases: [...new Set(aliases)],
        ...(artist.artistType ? { type: artist.artistType } : {}),
        ...(artist.id ? { url: `https://utaitedb.net/Artist/Details/${artist.id}` } : {}),
      };
    })
    .filter((artist) => artist.name.length > 0);
}

export function mapUtaitedbSongs(data: UtaiteResponse<UtaiteSong> | null | undefined, limit: number): ProviderSongHit[] {
  return (data?.items ?? [])
    .slice(0, limit)
    .map((song) => {
      const yearMatch = (song.publishDate ?? '').match(/^(\d{4})/);
      const aliases = (song.names ?? [])
        .map((entry) => entry.value ?? '')
        .filter((value) => value.length > 0 && value !== song.name);
      return {
        source: 'utaitedb' as const,
        title: song.name ?? '',
        artist: song.artistString ?? '',
        aliases: [...new Set(aliases)],
        ...(yearMatch ? { year: Number(yearMatch[1]) } : {}),
        ...(song.id ? { url: `https://utaitedb.net/Song/Details/${song.id}` } : {}),
      };
    })
    .filter((song) => song.title.length > 0);
}

export interface UtaitedbClient {
  searchArtists(query: string, limit?: number): Promise<ProviderResult<ProviderArtistHit>>;
  searchSongs(query: string, limit?: number): Promise<ProviderResult<ProviderSongHit>>;
}

export function createUtaitedbClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ttlMs?: number;
}): UtaitedbClient {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL;
  const http = createHttpClient({
    baseUrl: 'https://utaitedb.net',
    timeoutMs,
    minIntervalMs: 1_000,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function get<T>(path: string, params: Record<string, string>, cacheKey: string): Promise<T> {
    const cached = options.cache.get<T>(cacheKey);
    if (cached) return cached;
    const url = new URL(`${BASE}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const data = await http.json<T>(url.toString());
    options.cache.set(cacheKey, data, ttlMs);
    return data;
  }

  async function searchArtists(query: string, limit = 5): Promise<ProviderResult<ProviderArtistHit>> {
    const max = Math.max(1, Math.min(limit, 10));
    try {
      const data = await get<UtaiteResponse<UtaiteArtist>>(
        '/artists',
        { query, maxResults: String(max), lang: 'Japanese', fields: 'Names' },
        `utaitedb:artists:${normalizeKbText(query)}:${max}`,
      );
      return { items: mapUtaitedbArtists(data, max) };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function searchSongs(query: string, limit = 5): Promise<ProviderResult<ProviderSongHit>> {
    const max = Math.max(1, Math.min(limit, 10));
    try {
      const data = await get<UtaiteResponse<UtaiteSong>>(
        '/songs',
        { query, maxResults: String(max), lang: 'Japanese' },
        `utaitedb:songs:${normalizeKbText(query)}:${max}`,
      );
      return { items: mapUtaitedbSongs(data, max) };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { searchArtists, searchSongs };
}
