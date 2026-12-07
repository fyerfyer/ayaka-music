/**
 * 订阅页播客浏览的轻量 query 扩展。
 *
 * 只生成最多 3 个频道搜索变体（别名/译名/繁简/自然的合集写法），
 * 不参与结果取舍；失败或超时返回空数组，浏览结果完全由确定性搜索决定。
 */
import { z } from 'zod';
import type { LlmChat, LlmMessage } from '../llm/gateway.js';
import { JudgeCache } from '../llm/judge.js';
import { getLogger } from '../logging.js';
import { normalizeText } from '../search/text/normalize.js';

const log = getLogger('subscriptions');

export const BROWSE_EXPAND_PROMPT_VERSION = 'subscription-browse-expand-v1';
export const BROWSE_EXPAND_MAX_QUERIES = 3;
export const BROWSE_EXPAND_TIMEOUT_MS = 2_000;
export const BROWSE_EXPAND_CACHE_TTL_MS = 10 * 60_000;

export const browseExpandSchema = z.object({
  queries: z.array(z.string().min(1).max(80)).max(6).default([]),
});

export interface BrowseExpandOptions {
  llm: LlmChat;
  timeoutMs: number;
  model?: string;
  cache?: BrowseExpandCache;
}

/** 按归一化 query 缓存成功生成的变体；失败不写缓存，下一次仍可重试。 */
export class BrowseExpandCache {
  private readonly cache: JudgeCache<string[]>;

  constructor(ttlMs = BROWSE_EXPAND_CACHE_TTL_MS, now: () => number = Date.now, maxEntries = 200) {
    this.cache = new JudgeCache<string[]>(ttlMs, now, maxEntries);
  }

  get(query: string): string[] | undefined {
    return this.cache.get(BROWSE_EXPAND_PROMPT_VERSION, normalizeText(query));
  }

  set(query: string, queries: string[]): void {
    this.cache.set(BROWSE_EXPAND_PROMPT_VERSION, normalizeText(query), queries);
  }
}

function messagesFor(query: string): LlmMessage[] {
  return [
    {
      role: 'system',
      content: [
        '你是音乐/播客频道搜索的检索词扩展器。',
        '任务：为一个频道名、创作者名或合集名生成最多 3 个用于频道搜索的写法变体。',
        '规则：',
        '1. 保持原意：别名、中文/日文/英文互译、繁简写法、常见罗马字写法。',
        '2. 当查询本身像作品、歌单或合集时，可以自然补上「合集」「歌单」「精选」「翻唱合集」等集合词；不要为了数量硬加。',
        '3. 不要发明与原查询无关的类别、平台、人名或同名作品；无法确认时少给或不给。',
        '4. 不要重复原查询；只输出查询字符串，不要解释。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: JSON.stringify({ query }),
    },
  ];
}

function normalizeQueries(query: string, raw: string[]): string[] {
  const seen = new Set<string>([normalizeText(query)]);
  const out: string[] = [];
  for (const value of raw) {
    const text = value.trim();
    const key = normalizeText(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= BROWSE_EXPAND_MAX_QUERIES) break;
  }
  return out;
}

/** 外层超时兜底：即使注入的 LlmChat 忽略 timeoutMs，浏览也不能被扩展请求拖住。 */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`query 扩展超时（${ms}ms）`)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** 调 LLM 生成频道搜索变体；失败/超时返回 []。成功结果按归一化 query 缓存。 */
export async function expandBrowseQueries(
  options: BrowseExpandOptions,
  query: string,
): Promise<string[]> {
  const cached = options.cache?.get(query);
  if (cached) return cached;

  const startedAt = Date.now();
  const configured = options.llm.config();
  const model = options.model?.trim() || configured?.model;
  try {
    const result = await withTimeout(
      options.llm.complete(browseExpandSchema, messagesFor(query), {
        timeoutMs: options.timeoutMs,
        temperature: 0.1,
        thinking: 'disabled',
        ...(model ? { model } : {}),
      }),
      options.timeoutMs,
    );
    const queries = normalizeQueries(query, result.queries);
    options.cache?.set(query, queries);
    return queries;
  } catch (err) {
    log.warn(
      {
        err: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - startedAt,
        query,
      },
      '播客浏览 query 扩展失败，跳过变体',
    );
    return [];
  }
}
