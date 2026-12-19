/**
 * web_search 工具：联网搜索取发现型查询线索。provider 为可插拔接口（web-search/ 目录），
 * 当前仅 Tavily 实现；key 未配置时返回降级文案，由模型改走纯插件搜索。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { WebSearchProvider } from '../web-search/provider.js';
import { detectSearchIntent } from '../../search/text/recency.js';
import { WEB_SEARCH_MAX_RESULTS, toolError } from './shared.js';

export interface WebSearchToolDeps {
  /** null = 未配置 key（工具返回降级文案，不抛） */
  webSearch: WebSearchProvider | null;
}

export function createWebSearchTool(deps: WebSearchToolDeps) {
  return createTool({
    id: 'web_search',
    description:
      '联网搜索（Tavily），为“最近/流行/新出”类发现型查询取线索：歌名、番名、唱见名、新闻等。返回 results（title/url/snippet/publishedAt）。' +
      '用户说“最新/最近/今年”时传 timeRange（day/week/month/year，all=不限时间窗），或省略由 query 自动判断；结果里的 publishedAt 可用于核对时效。' +
      'Web 结果只是线索，不能当可播放证据：拿到线索后必须用 search_music 回音源验证。' +
      '未配置 key/额度用尽时返回错误，改用插件搜索与已有知识，并告知用户。',
    inputSchema: z.object({
      query: z.string().min(1),
      timeRange: z
        .enum(['day', 'week', 'month', 'year', 'all'])
        .optional()
        .describe('发布时间窗；最新/最近类查询建议传 year 或 month；all=不限'),
      topic: z.enum(['general', 'news']).optional().describe('general=通用，news=新闻时效'),
    }),
    outputSchema: z.object({
      results: z.array(
        z.object({
          title: z.string(),
          url: z.string(),
          snippet: z.string(),
          publishedAt: z.string().optional(),
        }),
      ),
      error: z.string().optional(),
    }),
    execute: async (input) => {
      if (!deps.webSearch) {
        return { results: [], error: 'web 搜索未配置 api key（config/ayaka.yaml 的 agent.websearch.api_key）' };
      }
      try {
        const intent = detectSearchIntent(input.query);
        const requested = input.timeRange ?? intent.timeRange;
        const timeRange = requested === 'all' ? undefined : requested;
        const results = await deps.webSearch.search(input.query, WEB_SEARCH_MAX_RESULTS, {
          ...(timeRange ? { timeRange } : {}),
          ...(input.topic ? { topic: input.topic } : {}),
        });
        return { results };
      } catch (err) {
        return { results: [], ...toolError(err) };
      }
    },
  });
}
