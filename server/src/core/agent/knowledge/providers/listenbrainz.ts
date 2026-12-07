/**
 * ListenBrainz Labs 相似艺人（协同过滤，无需 token）。
 *
 * 输入艺人名先经 MusicBrainz 解析 MBID，再查 Labs 的 similar-artists 数据集；
 * 这是艺人级线索，不是曲目级相似度。冷门艺人可能没有协同过滤邻居，
 * 返回空数组而不是错误；调用方继续用音频/平台标签降级。
 */
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, ProviderHttpError, type FetchLike } from '../http.js';
import { normalizeKbText } from '../normalize.js';
import type { MusicbrainzClient } from './musicbrainz.js';

const LABS_BASE = 'https://labs.api.listenbrainz.org';
const SIMILAR_TTL = 7 * 24 * 60 * 60 * 1000;
const MBID_TTL = 30 * 24 * 60 * 60 * 1000;
const MBID_MISS_TTL = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Labs 会退役旧算法；先试当前常用数据集，400 时切换下一个。
 * 这两个名字来自 Labs similar-artists 页面的可选算法列表。
 */
const ALGORITHMS = [
  'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30',
  'session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30',
] as const;

export interface ListenbrainzSimilarArtist {
  name: string;
  mbid?: string;
  /** 相对本批最高分的 0–1 相似度 */
  match: number;
  /** Labs 原始协同过滤分数 */
  score?: number;
  type?: string;
  comment?: string;
  /** 来自哪个种子艺人（多个种子合并时用 / 连接） */
  from?: string;
}

export interface ListenbrainzSeedArtist {
  name: string;
  mbid?: string;
  error?: string;
}

export interface ListenbrainzSimilarResult {
  seedArtists: ListenbrainzSeedArtist[];
  artists: ListenbrainzSimilarArtist[];
  errors: Record<string, string>;
}

export interface ListenbrainzClient {
  similarArtists(artist: string, limit?: number): Promise<ListenbrainzSimilarResult>;
}

/** 拆开 `すりぃ/ねね`、`Beta×Alpha`、`A feat. B`；不拆 `MYTH & ROID` 这类含 & 的组合名。 */
export function splitArtistNames(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/\s*(?:\/|、|,|，|×|＋|\+| feat\.?| ft\.?| x )\s*/i)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

interface RawSimilarArtist {
  artist_mbid?: unknown;
  name?: unknown;
  comment?: unknown;
  type?: unknown;
  score?: unknown;
}

/** Labs similar-artists 的纯映射：过滤空名/非正分，按分数排序并归一化 match。 */
export function mapListenbrainzSimilarArtists(
  json: unknown,
  limit: number,
): ListenbrainzSimilarArtist[] {
  const rows = Array.isArray(json) ? (json as RawSimilarArtist[]) : [];
  const mapped = rows
    .map((row) => {
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      const score = Number(row.score);
      return {
        name,
        ...(typeof row.artist_mbid === 'string' && row.artist_mbid
          ? { mbid: row.artist_mbid }
          : {}),
        score: Number.isFinite(score) ? score : 0,
        ...(typeof row.type === 'string' && row.type ? { type: row.type } : {}),
        ...(typeof row.comment === 'string' && row.comment ? { comment: row.comment } : {}),
      };
    })
    .filter((row) => row.name.length > 0 && row.score > 0)
    .sort((a, b) => b.score - a.score);
  const top = mapped[0]?.score ?? 0;
  return mapped.slice(0, Math.max(1, limit)).map((row) => ({
    ...row,
    match: top > 0 ? Math.round((row.score / top) * 1000) / 1000 : 0,
  }));
}

function contextScore(
  artist: { score?: number; type?: string; disambiguation?: string; aliases?: string[] },
  context: string[],
): number {
  let score = artist.score ?? 0;
  const text = `${artist.disambiguation ?? ''} ${(artist.aliases ?? []).join(' ')}`.toLowerCase();
  for (const other of context) {
    const value = other.trim().toLowerCase();
    if (value.length >= 2 && text.includes(value)) score += 20;
  }
  if (artist.type === 'Person' || artist.type === 'Group') score += 2;
  return score;
}

export function createListenbrainzClient(options: {
  cache: KnowledgeCache;
  musicbrainz: MusicbrainzClient;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): ListenbrainzClient {
  const http = createHttpClient({
    baseUrl: LABS_BASE,
    timeoutMs: Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, DEFAULT_TIMEOUT_MS),
    minIntervalMs: 1_000,
    defaultHeaders: {
      'user-agent': 'ayaka-music-pipe/0.1 (private local music app)',
    },
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  let algorithmIndex = 0;

  async function resolveMbid(
    name: string,
    context: string[],
  ): Promise<{ mbid?: string; error?: string }> {
    const key = `listenbrainz:mbid:${normalizeKbText(name)}`;
    const cached = options.cache.get<{ mbid: string | null }>(key);
    if (cached) {
      return cached.mbid ? { mbid: cached.mbid } : { error: 'MusicBrainz 未找到该艺人' };
    }
    const result = await options.musicbrainz.searchArtists(name, 5);
    if (result.error) return { error: result.error };
    const wanted = normalizeKbText(name);
    const exact = result.items.filter((item) => normalizeKbText(item.name) === wanted);
    const pool = exact.length > 0 ? exact : result.items.filter((item) => (item.score ?? 0) >= 95);
    if (pool.length === 0) {
      options.cache.set(key, { mbid: null }, MBID_MISS_TTL);
      return { error: 'MusicBrainz 没有足够可信的同名艺人' };
    }
    const scored = pool
      .map((candidate) => ({ candidate, score: contextScore(candidate, context) }))
      .sort((a, b) => b.score - a.score);
    const picked = scored[0]?.candidate;
    if (!picked?.mbid) {
      options.cache.set(key, { mbid: null }, MBID_MISS_TTL);
      return { error: 'MusicBrainz 结果缺少 MBID' };
    }
    // 同名艺人（如「ねね」）没有合作上下文时不要猜；让调用方补更完整的名字。
    if (scored.length > 1 && (scored[0]!.score - (scored[1]?.score ?? 0) < 10)) {
      return { error: 'MusicBrainz 同名候选不明确，请用更完整的艺人名/合作名' };
    }
    options.cache.set(key, { mbid: picked.mbid }, MBID_TTL);
    return { mbid: picked.mbid };
  }

  async function fetchSimilar(mbid: string, limit: number): Promise<ListenbrainzSimilarArtist[]> {
    const cacheKey = `listenbrainz:similar:${mbid}:${limit}`;
    const cached = options.cache.get<ListenbrainzSimilarArtist[]>(cacheKey);
    if (cached) return cached;

    let lastError: unknown = null;
    for (let attempt = 0; attempt < ALGORITHMS.length; attempt += 1) {
      const algorithm = ALGORITHMS[algorithmIndex]!;
      const url = new URL('/similar-artists/json', LABS_BASE);
      url.searchParams.set('artist_mbids', mbid);
      url.searchParams.set('algorithm', algorithm);
      try {
        const data = await http.json<unknown>(url.pathname + url.search);
        const artists = mapListenbrainzSimilarArtists(data, limit);
        options.cache.set(cacheKey, artists, SIMILAR_TTL);
        return artists;
      } catch (err) {
        lastError = err;
        // 400 = 数据集名已退役；换下一个算法再试。其余错误（超时/5xx）直接上抛。
        if (err instanceof ProviderHttpError && err.status === 400) {
          algorithmIndex = (algorithmIndex + 1) % ALGORITHMS.length;
          continue;
        }
        throw err;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error('ListenBrainz similar-artists 请求失败');
  }

  return {
    async similarArtists(artist, limit = 15) {
      const names = splitArtistNames(artist);
      const max = Math.max(1, Math.min(limit, 30));
      const seedArtists: ListenbrainzSeedArtist[] = [];
      const errors: Record<string, string> = {};
      const merged = new Map<string, ListenbrainzSimilarArtist>();
      for (const name of names) {
        const context = names.filter((value) => value !== name);
        const resolved = await resolveMbid(name, context);
        seedArtists.push({ name, ...resolved });
        if (!resolved.mbid) continue;
        try {
          const rows = await fetchSimilar(resolved.mbid, Math.max(max, 20));
          for (const row of rows) {
            const key = normalizeKbText(row.name);
            if (!key) continue;
            const current = merged.get(key);
            if (!current) {
              merged.set(key, { ...row, from: name });
            } else {
              const from = new Set([...(current.from?.split(' / ') ?? []), name]);
              merged.set(key, {
                ...current,
                match: Math.max(current.match, row.match),
                ...(row.score !== undefined
                  ? { score: Math.max(current.score ?? 0, row.score) }
                  : {}),
                from: [...from].join(' / '),
              });
            }
          }
        } catch (err) {
          errors[name] = err instanceof Error ? err.message : String(err);
        }
      }
      return {
        seedArtists,
        artists: [...merged.values()].sort((a, b) => b.match - a.match).slice(0, max),
        errors,
      };
    },
  };
}
