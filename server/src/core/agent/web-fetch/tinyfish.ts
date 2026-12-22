import type {
  WebFetchProvider,
  WebPageContent,
  WebPageFetcherOptions,
} from './types.js';
import { sliceTextSafe } from '@ayaka-music-pipe/agent-kit';
import { DEFAULT_FETCH_MAX_CHARS } from './text-utils.js';
import { assertSafeFetchUrlShape } from './safety.js';

export const TINYFISH_FETCH_ENDPOINT = 'https://api.fetch.tinyfish.ai';

const DEFAULT_PER_URL_TIMEOUT_MS = 15_000;

function sanitizeErrorText(text: string, apiKey: string): string {
  const redacted = apiKey.length > 0 ? text.split(apiKey).join('[redacted]') : text;
  return redacted.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function errorFromItem(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim() || '未知错误';
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['error', 'message', 'detail']) {
      if (typeof record[key] === 'string' && record[key].trim() !== '') {
        return record[key].trim();
      }
    }
    try {
      const text = JSON.stringify(value);
      if (text) return text.slice(0, 200);
    } catch {
      // 无法序列化的错误对象使用默认文案。
    }
  }
  return '未知错误';
}

function resolveProviderMaxChars(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_FETCH_MAX_CHARS;
  return Math.max(0, Math.floor(value));
}

function resolveTimeoutMs(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_PER_URL_TIMEOUT_MS;
  }
  return Math.max(1, Math.floor(value));
}

export function createTinyFishWebFetchProvider(options: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): WebFetchProvider {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiKey = options.apiKey;

  return {
    id: 'tinyfish',
    async fetch(url: string, fetchOptions: WebPageFetcherOptions = {}): Promise<WebPageContent> {
      // 远端请求前也做静态 URL 校验：不把本机/内网字面量、凭证或非法协议发出去。
      assertSafeFetchUrlShape(url);
      const timeoutMs = resolveTimeoutMs(fetchOptions.timeoutMs);
      const timeoutController = new AbortController();
      let timedOut = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeoutError = () => new Error(`TinyFish 抓取超时（${timeoutMs}ms）`);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          timeoutController.abort(timeoutError());
          reject(timeoutError());
        }, timeoutMs);
      });
      const signal = fetchOptions.signal
        ? AbortSignal.any([timeoutController.signal, fetchOptions.signal])
        : timeoutController.signal;

      try {
        const res = await Promise.race([
          fetchImpl(TINYFISH_FETCH_ENDPOINT, {
            method: 'POST',
            headers: {
              'X-API-Key': apiKey,
              'content-type': 'application/json',
              accept: 'application/json',
            },
            body: JSON.stringify({
              urls: [url],
              format: 'markdown',
              per_url_timeout_ms: timeoutMs,
            }),
            signal,
          }),
          timeoutPromise,
        ]);

        const text = await Promise.race([res.text(), timeoutPromise]);
        if (!res.ok) {
          const summary = sanitizeErrorText(text, apiKey);
          throw new Error(
            `TinyFish 抓取失败: HTTP ${res.status}${summary ? ` ${summary}` : ''}`,
          );
        }

        let payload: unknown;
        try {
          payload = JSON.parse(text);
        } catch {
          throw new Error(`TinyFish 抓取响应解析失败: ${sanitizeErrorText(text, apiKey)}`);
        }
        if (payload === null || typeof payload !== 'object') {
          throw new Error('TinyFish 抓取失败: 响应缺少 results');
        }
        const record = payload as { results?: unknown; errors?: unknown };
        if (Array.isArray(record.errors) && record.errors.length > 0) {
          const detail = sanitizeErrorText(errorFromItem(record.errors[0]), apiKey);
          throw new Error(`TinyFish 抓取失败: ${detail}`);
        }
        if (!Array.isArray(record.results) || record.results.length === 0) {
          throw new Error('TinyFish 抓取失败: 响应缺少 results');
        }
        const rawItem = record.results[0];
        if (rawItem === null || typeof rawItem !== 'object') {
          throw new Error('TinyFish 抓取失败: 响应缺少 results');
        }
        const item = rawItem as {
          url?: unknown;
          final_url?: unknown;
          title?: unknown;
          text?: unknown;
        };
        const rawText = typeof item.text === 'string' ? item.text : '';
        const limit = resolveProviderMaxChars(fetchOptions.maxChars);
        const content = sliceTextSafe(rawText, limit);
        const title = typeof item.title === 'string' ? item.title.trim() : '';
        const finalFromItem =
          typeof item.final_url === 'string' && item.final_url.trim() !== ''
            ? item.final_url.trim()
            : undefined;
        const finalUrl =
          finalFromItem ??
          (typeof item.url === 'string' && item.url.trim() !== '' ? item.url.trim() : url);
        return {
          url,
          finalUrl,
          status: 200,
          contentType: 'text/markdown',
          ...(title ? { title } : {}),
          content,
          totalChars: rawText.length,
          truncated: content.length < rawText.length,
        };
      } catch (err) {
        if (timedOut) throw timeoutError();
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
