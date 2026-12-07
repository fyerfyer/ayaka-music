/**
 * MusicBrainz 艺人搜索：拿中文/日文/罗马音别名与类型、国家。
 * 官方要求有意义的 User-Agent 与 1 req/s；搜索接口支持 inc=aliases（实测）。
 */
import type { ProviderArtistHit, ProviderResult } from '../types.js';
import { normalizeKbText } from '../normalize.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const BASE = 'https://musicbrainz.org';
const DEFAULT_TTL = 7 * 24 * 60 * 60 * 1000;

interface MusicbrainzArtist {
  id?: string;
  name?: string;
  'sort-name'?: string;
  type?: string;
  country?: string;
  disambiguation?: string;
  score?: number;
  aliases?: Array<{ name?: string }>;
}

interface MusicbrainzResponse {
  artists?: MusicbrainzArtist[];
}

const JUNK_ARTIST = /^\[?(unknown|unknown artist|no artist|various artists)\]?$/i;

export function mapMusicbrainzArtists(data: MusicbrainzResponse | null | undefined, limit: number): ProviderArtistHit[] {
  return (data?.artists ?? [])
    .slice(0, limit)
    .map((artist) => {
      const name = artist.name ?? '';
      const aliases = [
        ...(artist.aliases ?? []).map((alias) => alias.name ?? ''),
        ...(artist['sort-name'] && artist['sort-name'] !== name ? [artist['sort-name']] : []),
      ].filter((alias) => alias.length > 0 && alias !== name);
      return {
        source: 'musicbrainz' as const,
        name,
        aliases: [...new Set(aliases)],
        ...(artist.type ? { type: artist.type } : {}),
        ...(artist.country ? { country: artist.country } : {}),
        ...(artist.disambiguation ? { disambiguation: artist.disambiguation } : {}),
        ...(artist.score !== undefined ? { score: artist.score } : {}),
        ...(artist.id ? { mbid: artist.id } : {}),
        ...(artist.id ? { url: `https://musicbrainz.org/artist/${artist.id}` } : {}),
      };
    })
    .filter(
      (artist) =>
        artist.name.length > 0 &&
        !JUNK_ARTIST.test(artist.name) &&
        (artist.score === undefined || artist.score >= 40),
    );
}

export interface MusicbrainzClient {
  searchArtists(query: string, limit?: number): Promise<ProviderResult<ProviderArtistHit>>;
}

export function createMusicbrainzClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  ttlMs?: number;
}): MusicbrainzClient {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL;
  const http = createHttpClient({
    baseUrl: BASE,
    timeoutMs,
    minIntervalMs: 1_100,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    defaultHeaders: { 'user-agent': 'ayaka-music-pipe/0.1 (private local music app)' },
  });

  async function searchArtists(query: string, limit = 5): Promise<ProviderResult<ProviderArtistHit>> {
    const max = Math.max(1, Math.min(limit, 10));
    const cacheKey = `musicbrainz:artist:${normalizeKbText(query)}:${max}`;
    const cached = options.cache.get<ProviderArtistHit[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const url = new URL('/ws/2/artist', BASE);
      url.searchParams.set('query', query);
      url.searchParams.set('fmt', 'json');
      url.searchParams.set('limit', String(max));
      url.searchParams.set('inc', 'aliases');
      const data = await http.json<MusicbrainzResponse>(url.toString());
      const items = mapMusicbrainzArtists(data, max);
      options.cache.set(cacheKey, items, ttlMs);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { searchArtists };
}
