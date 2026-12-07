/**
 * LRCLIB（lrclib.net）adapter：精确 /api/get + 模糊 /api/search。
 * 只负责收集候选；是否接受由统一 scorer 决定。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getLogger } from '../../logging.js';
import {
  buildProviderQueries,
  isGenericTitle,
  splitArtistNames,
  type LyricsCandidate,
  type LyricsIdentity,
} from '../match/index.js';
import { candidateFromLrc } from './util.js';
import type { LyricsProvider } from './types.js';

const logger = getLogger('lyrics-lrclib');
const USER_AGENT = 'ayaka-music-pipe/0.3 (local personal use)';

export interface LrclibConfig {
  enabled: boolean;
  baseUrl: string;
  timeoutMs: number;
}

interface LrclibRecord {
  id: number;
  trackName?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
}

export interface LrclibFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<LrclibFetchResponse>;

export class LrclibSource implements LyricsProvider {
  readonly id = 'lrclib';
  readonly label = 'LRCLIB';
  readonly priority = 15;

  constructor(
    private readonly config: () => LrclibConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {}

  isEnabled(): boolean {
    return this.config().enabled;
  }

  async probe(): Promise<{ available: boolean; note?: string }> {
    const config = this.config();
    if (!config.enabled) return { available: false, note: '未启用' };
    try {
      const url = new URL(`${config.baseUrl}/api/search`);
      url.searchParams.set('q', 'test');
      const res = await this.fetchImpl(url.toString(), {
        headers: { 'user-agent': USER_AGENT },
        signal: AbortSignal.timeout(Math.min(2_000, config.timeoutMs)),
      });
      return { available: res.ok || res.status === 404, note: `HTTP ${res.status}` };
    } catch (err) {
      return { available: false, note: err instanceof Error ? err.message : String(err) };
    }
  }

  async search(
    item: MusicItem,
    identity: LyricsIdentity | null,
    signal?: AbortSignal,
  ): Promise<LyricsCandidate[]> {
    const config = this.config();
    if (!config.enabled || !identity) return [];
    const timeout = AbortSignal.timeout(config.timeoutMs);
    const composed = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const records: LrclibRecord[] = [];
    const exact = await this.getExact(config, item, identity, composed).catch((err: unknown) => {
      throw err;
    });
    if (exact) records.push(exact);
    if (records.length === 0) {
      records.push(...(await this.searchRecords(config, item, identity, composed)));
    }
    if (records.length === 0) return [];

    const candidates: LyricsCandidate[] = [];
    const seen = new Set<number>();
    for (const record of records) {
      if (seen.has(record.id) || record.instrumental) continue;
      seen.add(record.id);
      const lrc = record.syncedLyrics ?? record.plainLyrics;
      if (!lrc) continue;
      const mapped = candidateFromLrc({
        provider: this.id,
        providerId: String(record.id),
        title: record.trackName ?? '',
        artists: record.artistName ? splitArtistNames(record.artistName) : [],
        ...(record.albumName ? { album: record.albumName } : {}),
        ...(typeof record.duration === 'number' ? { duration: record.duration } : {}),
        lrc,
      });
      if (mapped) candidates.push(mapped);
    }
    logger.debug(
      { key: `${item.platform}:${item.id}`, records: records.length, candidates: candidates.length },
      'LRCLIB 候选收集完成',
    );
    return candidates;
  }

  private async getExact(
    config: LrclibConfig,
    item: MusicItem,
    identity: LyricsIdentity,
    signal: AbortSignal,
  ): Promise<LrclibRecord | null> {
    const title = identity.titles[0] ?? item.title;
    const artist = identity.artists[0] ?? item.artist;
    if (!title.trim()) return null;
    const url = new URL(`${config.baseUrl}/api/get`);
    url.searchParams.set('track_name', title);
    url.searchParams.set('artist_name', artist);
    if (item.album) url.searchParams.set('album_name', item.album);
    if (item.duration) url.searchParams.set('duration', String(Math.round(item.duration)));
    const res = await this.fetchImpl(url.toString(), {
      headers: { 'user-agent': USER_AGENT },
      signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
    const body = (await res.json()) as LrclibRecord;
    return body && typeof body === 'object' ? body : null;
  }

  private async searchRecords(
    config: LrclibConfig,
    item: MusicItem,
    identity: LyricsIdentity,
    signal: AbortSignal,
  ): Promise<LrclibRecord[]> {
    const request = async (params: Record<string, string>): Promise<LrclibRecord[]> => {
      const url = new URL(`${config.baseUrl}/api/search`);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      const res = await this.fetchImpl(url.toString(), {
        headers: { 'user-agent': USER_AGENT },
        signal,
      });
      if (res.status === 404) return [];
      if (!res.ok) throw new Error(`LRCLIB HTTP ${res.status}`);
      const body = (await res.json()) as unknown;
      return Array.isArray(body) ? (body as LrclibRecord[]) : [];
    };

    const queries = buildProviderQueries(identity, {
      maxTitles: 2,
      maxArtists: 2,
      maxQueries: 3,
      allowTitleOnly: (title) => !isGenericTitle(title),
    });
    for (const query of queries) {
      const structured = await request({
        track_name: query.title,
        ...(query.artist ? { artist_name: query.artist } : {}),
      });
      if (structured.length > 0) return structured;
    }
    return request({ q: [identity.titles[0] ?? item.title, identity.artists[0] ?? item.artist].filter(Boolean).join(' ') });
  }
}
