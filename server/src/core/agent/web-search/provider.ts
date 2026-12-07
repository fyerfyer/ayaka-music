/**
 * Agent 的 web_search 供应商层。provider 接口可插拔：当前仅 Tavily 实现，
 * 新增 provider 在 tavily.ts 旁加实现文件并在 resolve 里登记。
 * key 未配置时 resolveWebSearchProvider 返回 null，工具层返回降级文案。
 */
import { createTavilyProvider } from './tavily.js';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

export interface WebSearchOptions {
  /** Tavily 的发布时间窗；用于“最近/最新”发现型查询。 */
  timeRange?: 'day' | 'week' | 'month' | 'year';
  topic?: 'general' | 'news';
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
  throw new Error(`未知 agent.websearch.provider: ${providerId}`);
}
