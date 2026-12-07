/**
 * 手动网页搜索原曲：按需调用 web_search provider + LLM 从结果里提取候选原曲名。
 * 只服务候选弹窗的手动入口，不进入自动歌词匹配链路。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { z } from 'zod';
import type { LlmChat, LlmMessage } from '../../llm/gateway.js';
import { statusError } from '../../errors.js';
import { getLogger } from '../../logging.js';
import { createTtlCache } from '../../runtime/cache.js';
import { normalizeText } from '../../search/text/normalize.js';

const logger = getLogger('lyrics-web-search');

export interface LyricsWebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface LyricsWebSearchCandidate {
  title: string;
  artists: string[];
  confidence: 'high' | 'medium' | 'low';
  evidenceUrl: string;
  reason?: string;
}

export interface LyricsWebSearchResponse {
  query: string;
  results: LyricsWebSearchResult[];
  candidates: LyricsWebSearchCandidate[];
}

export interface LyricsWebSearchProvider {
  search(query: string, limit: number): Promise<LyricsWebSearchResult[]>;
}

export interface LyricsWebSearchResolverOptions {
  llm: LlmChat;
  provider: () => LyricsWebSearchProvider | null;
  timeoutMs?: number;
}

const SEARCH_LIMIT = 5;
const MAX_CANDIDATES = 3;
const CACHE_TTL_MS = 10 * 60_000;

const extractedSchema = z.object({
  candidates: z
    .array(
      z.object({
        title: z.string().describe('从结果中确认的原曲名（日文/英文原名优先）'),
        artists: z.array(z.string()).default([]).describe('原唱/原作者'),
        confidence: z.enum(['high', 'medium', 'low']).default('medium'),
        evidenceUrl: z.string().describe('支持该候选的 results URL'),
        reason: z.string().optional().describe('一句话说明依据'),
      }),
    )
    .max(MAX_CANDIDATES)
    .default([]),
});

function buildMessages(
  item: MusicItem,
  query: string,
  results: readonly LyricsWebSearchResult[],
): LlmMessage[] {
  const system =
    '你是歌词检索的网页结果整理器。给定 source 曲目和网页搜索结果，提取可能的原曲名与作者。\n' +
    '规则：\n' +
    '1. 只根据给定的 results 提取，不要用世界知识编造结果里没有的信息。\n' +
    '2. 中文译名必须同时给出 results 里出现的日文/英文原名。\n' +
    '3. 每条候选必须有 evidenceUrl，且必须是 results 中出现的 URL。\n' +
    '4. source.embedded/comments 是本地文件自带简介，可用于核对原曲/作者/动画线索，但仍需 results 支持。\n' +
    '5. 不确定时返回空数组，不要硬猜。\n' +
    '6. 优先采信 niconico / YouTube / Bilibili / 萌娘百科等结果。\n' +
    '7. 最多 3 条；只输出结构化结果，不要输出解释性正文。';
  const payload = {
    query,
    source: {
      platform: item.platform,
      title: item.title,
      artist: item.artist,
      album: item.album ?? null,
      duration: item.duration ?? null,
      embedded: item.extra?.embedded ?? null,
      comments: item.extra?.comments ?? null,
    },
    results: results.map((result) => ({
      title: result.title,
      url: result.url,
      snippet: result.snippet,
    })),
  };
  return [
    { role: 'system', content: system },
    { role: 'user', content: JSON.stringify(payload) },
  ];
}

/**
 * 默认查询：标题 + 原曲；不拼 item.artist（本地文件里常是上传者/搬运者，
 * 例如「玩二次元的」，会把真正歌手挤出搜索词）。调用方可以传更精确的 query。
 */
export function defaultWebSearchQuery(item: MusicItem): string {
  return [item.title, '原曲'].filter(Boolean).join(' ');
}

function normalizeCandidates(
  candidates: z.output<typeof extractedSchema>['candidates'],
  results: readonly LyricsWebSearchResult[],
): LyricsWebSearchCandidate[] {
  const urls = new Set(results.map((result) => result.url));
  const out: LyricsWebSearchCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const title = candidate.title.trim();
    const evidenceUrl = candidate.evidenceUrl.trim();
    if (!title || !evidenceUrl || !urls.has(evidenceUrl)) continue;
    const key = `${normalizeText(title)}\u0000${candidate.artists.map(normalizeText).join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      artists: candidate.artists.map((value) => value.trim()).filter(Boolean),
      confidence: candidate.confidence,
      evidenceUrl,
      ...(candidate.reason?.trim() ? { reason: candidate.reason.trim() } : {}),
    });
    if (out.length >= MAX_CANDIDATES) break;
  }
  return out;
}

export class LyricsWebSearchResolver {
  private readonly cache = createTtlCache<LyricsWebSearchResponse>(CACHE_TTL_MS);

  constructor(private readonly options: LyricsWebSearchResolverOptions) {}

  async search(item: MusicItem, query?: string): Promise<LyricsWebSearchResponse> {
    const provider = this.options.provider();
    if (!provider) {
      throw statusError(
        400,
        '未配置网页搜索：请到设置页配置 agent.websearch.api_key（或 config/ayaka.yaml）后重试',
      );
    }
    const text = query?.trim() || defaultWebSearchQuery(item);
    const key = `${item.platform}:${item.id}:${text}`;
    const cached = this.cache.get(key);
    if (cached) return cached;

    const results: LyricsWebSearchResult[] = (await provider.search(text, SEARCH_LIMIT))
      .slice(0, SEARCH_LIMIT)
      .map((result) => ({
        title: result.title,
        url: result.url,
        snippet: result.snippet,
      }));

    let candidates: LyricsWebSearchCandidate[] = [];
    try {
      const extracted = await this.options.llm.complete(
        extractedSchema,
        buildMessages(item, text, results),
        { temperature: 0, timeoutMs: this.options.timeoutMs ?? 8_000 },
      );
      candidates = normalizeCandidates(extracted.candidates, results);
    } catch (err) {
      logger.debug(
        {
          key: `${item.platform}:${item.id}`,
          err: err instanceof Error ? err.message : String(err),
        },
        '网页搜索候选提取失败，只返回原始结果',
      );
    }

    const response: LyricsWebSearchResponse = { query: text, results, candidates };
    this.cache.set(key, response);
    return response;
  }
}
