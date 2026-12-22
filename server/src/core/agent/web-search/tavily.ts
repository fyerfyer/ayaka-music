/**
 * Tavily web 搜索 provider：POST https://api.tavily.com/search。
 * fetch 可注入，单测用替身；HTTP 错误原样上抛 message（由工具层归一为 error 字段）。
 */
import type { WebSearchOptions, WebSearchProvider, WebSearchResult } from './provider.js';

const TAVILY_ENDPOINT = 'https://api.tavily.com/search';

interface TavilyResponse {
  results?: Array<{
    title?: string;
    url?: string;
    content?: string;
    published_date?: string;
  }>;
}

export function createTavilyProvider(options: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): WebSearchProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    id: 'tavily',
    async search(
      query: string,
      limit: number,
      searchOptions: WebSearchOptions = {},
    ): Promise<WebSearchResult[]> {
      const res = await fetchImpl(TAVILY_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        ...(searchOptions.signal ? { signal: searchOptions.signal } : {}),
        body: JSON.stringify({
          api_key: options.apiKey,
          query,
          max_results: limit,
          topic: searchOptions.topic ?? 'general',
          search_depth: 'basic',
          include_published_date: true,
          ...(searchOptions.timeRange ? { time_range: searchOptions.timeRange } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Tavily 搜索失败: HTTP ${res.status} ${body.slice(0, 200)}`);
      }
      const data = (await res.json()) as TavilyResponse;
      return (data.results ?? [])
        .filter((r) => typeof r.url === 'string')
        .map((r) => ({
          title: r.title ?? '',
          url: r.url as string,
          snippet: (r.content ?? '').slice(0, 300),
          publishedAt: r.published_date ?? undefined,
        }));
    },
  };
}
