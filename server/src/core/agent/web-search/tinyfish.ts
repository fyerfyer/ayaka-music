/**
 * TinyFish TinySearch provider：GET https://api.search.tinyfish.ai。
 * 认证走 X-API-Key；objective 原样映射 purpose，timeRange 映射 recency_minutes，
 * topic=news 映射 domain_type=news，page 从 0 开始翻页并按 URL 去重。
 */
import type { WebSearchOptions, WebSearchProvider, WebSearchResult } from './provider.js';

export const TINYFISH_SEARCH_ENDPOINT = 'https://api.search.tinyfish.ai';

const MAX_PAGES = 10;

const RECENCY_MINUTES: Record<NonNullable<WebSearchOptions['timeRange']>, number> = {
  day: 1440,
  week: 10080,
  month: 43200,
  year: 525600,
};

function normalizeResults(payload: unknown): WebSearchResult[] {
  if (payload === null || typeof payload !== 'object') return [];
  const results = (payload as { results?: unknown }).results;
  if (!Array.isArray(results)) return [];
  const out: WebSearchResult[] = [];
  for (const raw of results) {
    if (raw === null || typeof raw !== 'object') continue;
    const item = raw as {
      title?: unknown;
      url?: unknown;
      snippet?: unknown;
      date?: unknown;
    };
    if (typeof item.url !== 'string') continue;
    const url = item.url.trim();
    if (!url) continue;
    const result: WebSearchResult = {
      title: typeof item.title === 'string' ? item.title : '',
      url,
      snippet: typeof item.snippet === 'string' ? item.snippet : '',
    };
    if (typeof item.date === 'string' && item.date.trim() !== '') {
      result.publishedAt = item.date;
    }
    out.push(result);
  }
  return out;
}

function sanitizeErrorBody(text: string, apiKey: string): string {
  // 响应体可能回显凭证；错误消息只保留摘要，不把 key 带出去。
  const redacted = apiKey.length >= 4 ? text.split(apiKey).join('[redacted]') : text;
  return redacted.slice(0, 200);
}

export function createTinyFishProvider(options: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): WebSearchProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  return {
    id: 'tinyfish',
    async search(
      query: string,
      limit: number,
      searchOptions: WebSearchOptions = {},
    ): Promise<WebSearchResult[]> {
      const target = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 1;
      const seen = new Set<string>();
      const out: WebSearchResult[] = [];

      for (let page = 0; page < MAX_PAGES && out.length < target; page += 1) {
        const url = new URL(TINYFISH_SEARCH_ENDPOINT);
        url.searchParams.set('query', query);
        url.searchParams.set('page', String(page));
        if (searchOptions.objective) {
          url.searchParams.set('purpose', searchOptions.objective);
        }
        if (searchOptions.timeRange) {
          url.searchParams.set('recency_minutes', String(RECENCY_MINUTES[searchOptions.timeRange]));
        }
        if (searchOptions.topic === 'news') {
          url.searchParams.set('domain_type', 'news');
        }

        const res = await fetchImpl(url, {
          method: 'GET',
          headers: {
            'X-API-Key': options.apiKey,
            accept: 'application/json',
          },
          ...(searchOptions.signal ? { signal: searchOptions.signal } : {}),
        });
        const text = await res.text();
        if (!res.ok) {
          const body = sanitizeErrorBody(text, options.apiKey);
          throw new Error(`TinyFish 搜索失败: HTTP ${res.status} ${body}`);
        }
        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          const body = sanitizeErrorBody(text, options.apiKey);
          throw new Error(`TinyFish 搜索响应解析失败: ${body}`);
        }

        const pageResults = normalizeResults(payload);
        if (pageResults.length === 0) break;
        let added = 0;
        for (const result of pageResults) {
          if (seen.has(result.url)) continue;
          seen.add(result.url);
          out.push(result);
          added += 1;
          if (out.length >= target) break;
        }
        if (added === 0) break;
      }

      return out.slice(0, target);
    },
  };
}
