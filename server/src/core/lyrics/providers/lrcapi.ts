/**
 * LrcApi（自托管多源歌词服务）adapter。
 *
 * 只依赖 `/jsonapi`：返回候选数组，候选的 `lyrics` 可能是同步 LRC，也可能是
 * `[!text]` 纯文本。LrcApi 会把查询的 title/artist 原样回显，候选本身不带可靠的
 * 专辑/时长/封面；因此这里只把 LRC 文件头 `[ti:]/[ar:]/[al:]/[length:]` 当候选元数据，
 * 绝不用查询回显做身份判断。是否接受由统一 scorer 决定。
 */
import { createHash } from 'node:crypto';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getLogger } from '../../logging.js';
import {
  buildProviderQueries,
  isGenericTitle,
  type LyricsCandidate,
  type LyricsIdentity,
} from '../match/index.js';
import { candidateFromLrc } from './util.js';
import type { LyricsProvider } from './types.js';

const logger = getLogger('lyrics-lrcapi');

export interface LrcApiConfig {
  enabled: boolean;
  baseUrl: string;
  auth: string;
  timeoutMs: number;
}

interface LrcApiCandidate {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  /** LrcApi 统一字段；部分旧版本返回 lrc */
  lyrics?: string;
  lrc?: string;
}

export interface LrcApiFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<LrcApiFetchResponse>;

function candidateText(candidate: LrcApiCandidate): string | null {
  const text = candidate.lyrics ?? candidate.lrc;
  return typeof text === 'string' && text.trim() ? text : null;
}

function candidateId(candidate: LrcApiCandidate, lrc: string): string {
  return candidate.id?.trim() || createHash('sha1').update(lrc).digest('hex').slice(0, 16);
}

export class LrcApiSource implements LyricsProvider {
  readonly id = 'lrcapi';
  readonly label = 'LrcApi';
  readonly priority = 20;

  constructor(
    private readonly config: () => LrcApiConfig,
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {}

  isEnabled(): boolean {
    return this.config().enabled;
  }

  async probe(): Promise<{ available: boolean; note?: string }> {
    const config = this.config();
    if (!config.enabled) return { available: false, note: '未启用' };
    try {
      const res = await this.fetchImpl(this.url('/'), {
        method: 'GET',
        redirect: 'manual',
        headers: this.headers(config),
        signal: AbortSignal.timeout(Math.min(2_000, config.timeoutMs)),
      });
      return { available: res.status >= 200 && res.status < 400, note: `HTTP ${res.status}` };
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
    const queries = buildProviderQueries(identity, {
      maxTitles: 2,
      maxArtists: 2,
      maxQueries: 3,
      // 泛标题（III/Hello/Stay…）不做 title-only 查询，避免只靠标题命中另一首歌。
      allowTitleOnly: (title) => !isGenericTitle(title),
    });
    if (queries.length === 0) return [];

    const results = await Promise.allSettled(
      queries.map((query) => this.request(config, query.title, query.artist, signal)),
    );
    const candidates: LyricsCandidate[] = [];
    const seen = new Set<string>();
    let networkError: unknown = null;
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        networkError = result.reason;
        return;
      }
      const query = queries[index]!;
      for (const candidate of result.value) {
        const lrc = candidateText(candidate);
        if (!lrc) continue;
        const providerId = candidateId(candidate, lrc);
        const key = `${providerId}\u0000${lrc.slice(0, 120)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const mapped = candidateFromLrc({
          provider: this.id,
          providerId,
          title: query.title,
          artists: [],
          lrc,
        });
        if (mapped) candidates.push(mapped);
      }
    });
    if (candidates.length === 0 && networkError) throw networkError;
    logger.debug(
      { key: `${item.platform}:${item.id}`, queries: queries.length, candidates: candidates.length },
      'LrcApi 候选收集完成',
    );
    return candidates;
  }

  private url(path: string): string {
    return `${this.config().baseUrl.replace(/\/+$/, '')}${path}`;
  }

  private headers(config: LrcApiConfig): Record<string, string> {
    return config.auth ? { authorization: config.auth } : {};
  }

  private async request(
    config: LrcApiConfig,
    title: string,
    artist: string,
    signal?: AbortSignal,
  ): Promise<LrcApiCandidate[]> {
    const url = new URL(`${config.baseUrl.replace(/\/+$/, '')}/jsonapi`);
    url.searchParams.set('title', title);
    url.searchParams.set('artist', artist);
    url.searchParams.set('album', '');
    const timeout = AbortSignal.timeout(config.timeoutMs);
    const res = await this.fetchImpl(url.toString(), {
      headers: this.headers(config),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`LrcApi HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    if (!Array.isArray(body)) return [];
    return body.filter((value): value is LrcApiCandidate => typeof value === 'object' && value !== null);
  }
}
