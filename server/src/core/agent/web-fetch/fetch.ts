import { assertSafeFetchUrl } from './safety.js';
import { extractReadableContent, normalizePlainText } from './extract.js';
import {
  HTML_CONTENT_TYPES,
  decodeBody,
  isSupportedContentType,
  parseMediaType,
} from './decode.js';
import type {
  WebPageContent,
  WebPageFetcher,
  WebPageFetcherDeps,
  WebPageFetcherOptions,
} from './types.js';

export type {
  WebPageContent,
  WebPageFetcher,
  WebPageFetcherDeps,
  WebPageFetcherOptions,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const REQUEST_HEADERS = {
  'user-agent': 'ayaka-music-pipe/1.0 (local agent web_fetch)',
  accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
  'accept-encoding': 'identity',
};

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function buildAbortError(signal: AbortSignal | undefined, timedOut: boolean, timeoutMs: number): Error {
  if (timedOut) return new Error(`网页抓取超时（${timeoutMs}ms）`);
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const error = new Error('网页抓取已取消');
  error.name = 'AbortError';
  return error;
}

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  makeError: () => Error,
): Promise<T> {
  if (signal.aborted) return Promise.reject(makeError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(makeError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

interface BodyReadResult {
  bytes: Uint8Array;
  sizeTruncated: boolean;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
  makeError: () => Error,
): Promise<BodyReadResult> {
  const body = response.body;
  if (!body) return { bytes: new Uint8Array(0), sizeTruncated: false };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let sizeTruncated = false;

  try {
    while (true) {
      const { done, value } = await raceWithSignal(reader.read(), signal, makeError);
      if (done) break;
      if (!value || value.length === 0) continue;

      const remaining = maxBytes - total;
      if (remaining <= 0) {
        sizeTruncated = true;
        break;
      }
      if (value.length > remaining) {
        chunks.push(value.slice(0, remaining));
        total += remaining;
        sizeTruncated = true;
        break;
      }
      chunks.push(value);
      total += value.length;
    }
  } catch (err) {
    // 取消流的失败不覆盖原始错误；不阻塞等待，避免超时/取消被挂起的 cancel 拖住。
    void reader.cancel().catch(() => undefined);
    throw err;
  } finally {
    if (sizeTruncated) {
      // 不等待 cancel：部分底层流 cancel 可能挂起，超限时只做尽力取消，不能阻塞返回。
      try {
        void reader.cancel().catch(() => undefined);
      } catch {
        // 超限后取消失败不影响已读内容。
      }
    } else {
      try {
        reader.releaseLock();
      } catch {
        // 释放读锁失败不影响结果。
      }
    }
  }

  return { bytes: concatChunks(chunks, total), sizeTruncated };
}

function cancelResponseBody(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // 释放重定向/错误响应体失败不影响主流程。
  }
}

export function createWebPageFetcher(deps: WebPageFetcherDeps = {}): WebPageFetcher {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const lookup = deps.lookup;

  return async (url, options = {}) => {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const externalSignal = options.signal;

    if (externalSignal?.aborted) {
      throw buildAbortError(externalSignal, false, timeoutMs);
    }

    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`网页抓取超时（${timeoutMs}ms）`));
    }, timeoutMs);
    const combinedSignal = externalSignal
      ? AbortSignal.any([timeoutController.signal, externalSignal])
      : timeoutController.signal;
    const makeError = () => buildAbortError(externalSignal ?? combinedSignal, timedOut, timeoutMs);

    try {
      let currentUrl = url;
      let redirects = 0;
      let response: Response;

      while (true) {
        await raceWithSignal(
          assertSafeFetchUrl(currentUrl, lookup ? { lookup } : {}),
          combinedSignal,
          makeError,
        );

        response = await raceWithSignal(
          fetchImpl(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            headers: { ...REQUEST_HEADERS },
            signal: combinedSignal,
          }),
          combinedSignal,
          makeError,
        );

        const status = response.status;
        if (!REDIRECT_STATUSES.has(status)) break;

        if (redirects >= MAX_REDIRECTS) {
          cancelResponseBody(response);
          throw new Error(`重定向次数过多（最多 ${MAX_REDIRECTS} 跳）`);
        }
        const location = response.headers.get('location');
        if (!location) {
          cancelResponseBody(response);
          throw new Error(`重定向响应缺少 Location 头（HTTP ${status}）`);
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          cancelResponseBody(response);
          throw new Error(`无效的重定向地址: ${location}`);
        }
        cancelResponseBody(response);
        currentUrl = nextUrl.href;
        redirects += 1;
      }

      const contentTypeHeader = response.headers.get('content-type') ?? '';
      const mediaType = parseMediaType(contentTypeHeader);
      const status = response.status;

      if (status < 200 || status >= 300) {
        let summary = '';
        try {
          const errorBody = await readBodyWithLimit(
            response,
            Math.min(Math.max(maxBytes, 1), 4096),
            combinedSignal,
            makeError,
          );
          summary = decodeBody(errorBody.bytes, contentTypeHeader, mediaType)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 200);
        } catch (err) {
          if (combinedSignal.aborted) throw err;
          summary = '';
        }
        throw new Error(`HTTP ${status}${summary ? `: ${summary}` : ''}`);
      }

      if (!isSupportedContentType(mediaType)) {
        cancelResponseBody(response);
        throw new Error(`不支持的内容类型: ${contentTypeHeader.trim() || '(空)'}`);
      }

      const { bytes, sizeTruncated } = await readBodyWithLimit(
        response,
        maxBytes,
        combinedSignal,
        makeError,
      );
      const decoded = decodeBody(bytes, contentTypeHeader, mediaType);
      const extracted = HTML_CONTENT_TYPES.has(mediaType)
        ? extractReadableContent(decoded, { maxChars: options.maxChars })
        : normalizePlainText(decoded, { maxChars: options.maxChars });

      return {
        url,
        finalUrl: currentUrl,
        status,
        contentType: contentTypeHeader.trim(),
        ...(extracted.title ? { title: extracted.title } : {}),
        content: extracted.content,
        totalChars: extracted.totalChars,
        truncated: extracted.truncated || sizeTruncated,
      };
    } catch (err) {
      if (combinedSignal.aborted) {
        throw buildAbortError(externalSignal ?? combinedSignal, timedOut, timeoutMs);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}

export const fetchWebPage: WebPageFetcher = createWebPageFetcher();
