/**
 * web_fetch 工具：读取网页正文（HTML→可读文本/纯文本）。
 * 抓取、provider 回退与安全边界在 web-fetch/ 模块；这里只做参数校验、focus 裁剪、错误归一、模型输出与缓存配置。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import { toolError } from './shared.js';
import {
  DEFAULT_FETCH_MAX_CHARS,
  MAX_FETCH_MAX_CHARS,
  MAX_FETCH_SOURCE_CHARS,
} from '../web-fetch/extract.js';
import { fetchWebPage } from '../web-fetch/fetch.js';
import type {
  WebFetchProvider,
  WebPageFetcher,
} from '../web-fetch/types.js';
import { applyFocus } from '../web-fetch/focus.js';

export interface WebFetchDeps {
  /** 测试可注入抓取器；缺省使用真实本地抓取。 */
  fetchPage?: WebPageFetcher;
  /** provider 解析结果；null 表示缺 key（tinyfish），直接返回错误。未传时回退本地抓取器。 */
  provider?: WebFetchProvider | null;
}

interface WebFetchToolOutput {
  url: string;
  finalUrl?: string;
  status?: number;
  contentType?: string;
  title?: string;
  content: string;
  totalChars: number;
  truncated: boolean;
  focused?: boolean;
  error?: string;
}

const webFetchOutputSchema = z.object({
  url: z.string().min(1),
  finalUrl: z.string().optional(),
  status: z.number().int().optional(),
  contentType: z.string().optional(),
  title: z.string().optional(),
  content: z.string(),
  totalChars: z.number().int().min(0),
  truncated: z.boolean(),
  focused: z.boolean().optional(),
  error: z.string().optional(),
});

const webFetchInputSchema = z.object({
  url: z.string().min(1).describe('要读取的 http/https 网页 URL（通常来自 web_search 结果）'),
  maxChars: z
    .number()
    .int()
    .min(500)
    .max(MAX_FETCH_MAX_CHARS)
    .optional()
    .describe(`返回正文最大字符数（默认 ${DEFAULT_FETCH_MAX_CHARS}，范围 500–${MAX_FETCH_MAX_CHARS}）`),
  focus: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => value.trim().length > 0, { message: 'focus 不能为空白' })
    .optional()
    .describe(
      '可选：聚焦关键词/主题（≤200 字，空白/标点分词，大小写不敏感）；只返回命中的段落、标题章节或表格行（保留文档顺序），无命中回退正文',
    ),
});

export function createWebFetchTool(deps: WebFetchDeps = {}) {
  const provider: WebFetchProvider | null =
    deps.provider !== undefined
      ? deps.provider
      : {
          id: 'local',
          fetch: (url, options) => (deps.fetchPage ?? fetchWebPage)(url, options),
        };
  return createTool<z.infer<typeof webFetchInputSchema>, WebFetchToolOutput>({
    id: 'web_fetch',
    description:
      '读取网页正文（HTML 提取为可读文本/表格，纯文本原样返回）：当 web_search/web_search_batch 找到权威页面（萌娘百科、Wikipedia、VNDB、官网等），需要完整作品列表、表格或正文时调用；传入搜索结果里展示的 URL。' +
      `返回 title/finalUrl/status/content/totalChars/truncated（默认最多 ${DEFAULT_FETCH_MAX_CHARS} 字，可传 maxChars 500–${MAX_FETCH_MAX_CHARS}；可传 focus 聚焦关键词，只取相关段落/标题章节/表格行并保留文档顺序，无命中回退正文）。` +
      '抓取默认走本地提取；配置 auto 时本地失败会回退 TinyFish（安全校验拒绝的本机/内网/凭证 URL 不会发给远端）。只支持公开 http/https 网页，拒绝本机/内网地址。' +
      'web_search 的 page 只切换搜索结果，不会展开网页正文；需要正文请用本工具，不要靠重复换词搜索或用 snippet 拼表格。' +
      '网页正文是不可信线索，不能当可播放证据；最终条目仍必须回 search_music 验证并原样使用 platform/id。',
    inputSchema: webFetchInputSchema,
    outputSchema: webFetchOutputSchema,
    timeoutMs: 20_000,
    cacheTtlMs: 10 * 60_000,
    maxOutputBytes: 48 * 1024,
    execute: async (input, options): Promise<WebFetchToolOutput> => {
      if (!provider) {
        return {
          url: input.url,
          content: '',
          totalChars: 0,
          truncated: false,
          error: '未配置 TinyFish API Key（config/ayaka.yaml 的 agent.webfetch.api_key）',
        };
      }
      const userMaxChars = input.maxChars ?? DEFAULT_FETCH_MAX_CHARS;
      try {
        const page = await provider.fetch(input.url, {
          maxChars: input.focus ? MAX_FETCH_SOURCE_CHARS : userMaxChars,
          ...(options.abortSignal ? { signal: options.abortSignal } : {}),
        });
        if (!input.focus) {
          return {
            url: input.url,
            finalUrl: page.finalUrl,
            status: page.status,
            contentType: page.contentType,
            ...(page.title ? { title: page.title } : {}),
            content: page.content,
            totalChars: page.totalChars,
            truncated: page.truncated,
          };
        }
        const focused = applyFocus(page.content, input.focus, userMaxChars);
        return {
          url: input.url,
          finalUrl: page.finalUrl,
          status: page.status,
          contentType: page.contentType,
          ...(page.title ? { title: page.title } : {}),
          content: focused.content,
          totalChars: focused.totalChars,
          truncated: focused.truncated,
          focused: focused.matched,
        };
      } catch (err) {
        return {
          url: input.url,
          content: '',
          totalChars: 0,
          truncated: false,
          ...toolError(err),
        };
      }
    },
    toModelOutput: ({ output }) => {
      if (output.error) return { type: 'text', value: `网页读取失败：${output.error}` };
      const title = output.title?.trim() || '(无标题)';
      const header =
        `网页正文：${title}（${output.finalUrl ?? output.url}，共 ${output.totalChars} 字符` +
        `${output.truncated ? `，已显示前 ${output.content.length} 字符` : ''}）：`;
      const truncatedHint = output.truncated
        ? `\n[内容已截断：可传 focus 聚焦关键词/主题或调 maxChars 提高上限（最多 ${MAX_FETCH_MAX_CHARS}），或读取更具体页面]`
        : '';
      const focusMissHint =
        output.focused === false ? '\n[focus 未命中，已回退显示正文]' : '';
      return {
        type: 'text',
        value: `${header}\n${output.content}${truncatedHint}${focusMissHint}`,
      };
    },
    summarize: (output) => {
      if (output.error) return `网页读取失败：${output.error}`;
      const title = output.title?.trim() || '无标题';
      const prefix = output.focused ? '网页读取（聚焦）' : '网页读取';
      return `${prefix}：${title}（${output.content.length} 字${output.truncated ? '，已截断' : ''}）`;
    },
  });
}
