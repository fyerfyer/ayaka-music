/**
 * Agent 的 web_search 供应商层。provider 接口可插拔：实现位于同目录
 * （tavily.ts / tinyfish.ts）；新增 provider 在此登记。
 * key 未配置时 resolveWebSearchProvider 返回 null，工具层返回降级文案。
 */
import { createTavilyProvider } from './tavily.js';
import { createTinyFishProvider } from './tinyfish.js';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export interface WebSearchOptions {
  /** 发布时间窗；Tavily 传 time_range，TinyFish 映射 recency_minutes。 */
  timeRange?: 'day' | 'week' | 'month' | 'year';
  topic?: 'general' | 'news';
  /** LLM 生成的多步搜索意图（工具必填并原样透传）；TinyFish 映射 purpose，Tavily 忽略。 */
  objective?: string;
  /** 工具取消/超时信号：透传给 fetch，避免后台继续请求和写缓存。 */
  signal?: AbortSignal;
}

export interface WebSearchProvider {
  readonly id: string;
  search(query: string, limit: number, options?: WebSearchOptions): Promise<WebSearchResult[]>;
}

/**
 * 按 settings（agent.websearch.provider / agent.websearch.api_key）解析 provider。
 * key 取 YAML agent.websearch.api_key；缺 key 返回 null（工具层降级）。
 */
export function resolveWebSearchProvider(getSetting: (key: string) => string | null): WebSearchProvider | null {
  const providerId = getSetting('agent.websearch.provider') ?? 'tavily';
  const apiKey = getSetting('agent.websearch.api_key') ?? '';
  if (!apiKey) return null;
  if (providerId === 'tavily') return createTavilyProvider({ apiKey });
  if (providerId === 'tinyfish') return createTinyFishProvider({ apiKey });
  throw new Error(`未知 agent.websearch.provider: ${providerId}`);
}
