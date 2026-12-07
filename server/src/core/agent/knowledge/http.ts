/**
 * 外部 provider 的最小 HTTP 基础设施：baseUrl、默认头、超时、限流、重试、JSON/文本解析。
 *
 * 零依赖：Node 22 全局 fetch + AbortSignal.timeout/any；fetch 可注入，provider 映射测试
 * 不需要真实网络。provider 只声明自己的 baseUrl/限流间隔/UA，不再各自拼请求头。
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DEFAULT_USER_AGENT = 'ayaka-music-pipe/0.1 (private local music app)';

export interface ProviderHttpErrorOptions {
  retryable?: boolean;
  retryAfterMs?: number;
}

export class ProviderHttpError extends Error {
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(
    readonly status: number,
    message: string,
    options: ProviderHttpErrorOptions = {},
  ) {
    super(message);
    this.name = 'ProviderHttpError';
    this.retryable =
      options.retryable ?? (status === 429 || status === 502 || status === 503 || status === 504);
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** 可被 AbortSignal 中断的 sleep；普通调用可省略 signal。 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 串行限流：同一个 provider 的请求按 minIntervalMs 间隔排队。 */
export class RateLimiter {
  private chain: Promise<void> = Promise.resolve();
  private lastAt = 0;

  constructor(private readonly minIntervalMs: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.chain;
    this.chain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      const wait = this.lastAt + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      return await fn();
    } finally {
      this.lastAt = Date.now();
      release();
    }
  }
}

export interface FetchJsonOptions {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  /** 是否允许重试；缺省 GET 重试、POST 不重试。 */
  retry?: boolean;
  /** 超时是否重试（默认 false，避免双倍延迟）。 */
  retryOnTimeout?: boolean;
}

export interface RetryOptions {
  /** 最多重试次数（不含首次请求）。 */
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** 超时是否重试；默认 false。 */
  retryOnTimeout?: boolean;
}

export interface HttpClientOptions {
  baseUrl?: string;
  defaultHeaders?: Record<string, string>;
  timeoutMs?: number;
  /** >0 时启用串行限流（同一个 client 的请求间隔）。 */
  minIntervalMs?: number;
  retry?: RetryOptions;
  fetchImpl?: FetchLike;
}

const DEFAULT_TIMEOUT_MS = 6_000;
const DEFAULT_RETRY: Required<RetryOptions> = {
  attempts: 1,
  baseDelayMs: 250,
  maxDelayMs: 2_000,
  retryOnTimeout: false,
};

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}

function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError;
}

export class HttpClient {
  private readonly baseUrl: string | undefined;
  private readonly defaultHeaders: Record<string, string>;
  private readonly timeoutMs: number;
  private readonly retry: Required<RetryOptions>;
  private readonly fetchImpl: FetchLike;
  private readonly limiter: RateLimiter | null;

  constructor(options: HttpClientOptions = {}) {
    this.baseUrl = options.baseUrl?.replace(/\/+$/, '');
    this.defaultHeaders = options.defaultHeaders ?? {};
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retry = { ...DEFAULT_RETRY, ...(options.retry ?? {}) };
    this.fetchImpl = options.fetchImpl ?? (fetch as unknown as FetchLike);
    this.limiter =
      options.minIntervalMs && options.minIntervalMs > 0
        ? new RateLimiter(options.minIntervalMs)
        : null;
  }

  async json<T>(path: string, options: FetchJsonOptions = {}): Promise<T> {
    const res = await this.request(path, {
      ...options,
      headers: { accept: 'application/json', ...options.headers },
    });
    return (await res.json()) as T;
  }

  async text(path: string, options: FetchJsonOptions = {}): Promise<string> {
    const res = await this.request(path, {
      ...options,
      headers: { accept: 'text/html', ...options.headers },
    });
    return res.text();
  }

  private url(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    if (!this.baseUrl) return path;
    return `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  private signal(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
    const signals: AbortSignal[] = [];
    if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs));
    if (external) signals.push(external);
    if (signals.length === 0) return undefined;
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  }

  private async request(path: string, options: FetchJsonOptions = {}): Promise<Response> {
    const run = (): Promise<Response> => this.requestWithRetry(path, options);
    return this.limiter ? this.limiter.run(run) : run();
  }

  private async requestWithRetry(path: string, options: FetchJsonOptions): Promise<Response> {
    const method = options.method ?? 'GET';
    const url = this.url(path);
    const body =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    const headers: Record<string, string> = {
      'user-agent': DEFAULT_USER_AGENT,
      ...this.defaultHeaders,
      ...(body !== undefined && !options.headers?.['content-type']
        ? { 'content-type': 'application/json' }
        : {}),
      ...options.headers,
    };
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const retry = options.retry ?? method === 'GET';
    const maxRetries = retry ? this.retry.attempts : 0;
    const retryOnTimeout = options.retryOnTimeout ?? this.retry.retryOnTimeout;
    const fetchImpl = options.fetchImpl ?? this.fetchImpl;

    for (let attempt = 0; ; attempt += 1) {
      try {
        const res = await fetchImpl(url, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: this.signal(timeoutMs, options.signal),
        });
        if (!res.ok) {
          const detail = await res.text().catch(() => '');
          throw new ProviderHttpError(
            res.status,
            `HTTP ${res.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`,
            { retryAfterMs: retryAfterMs(res.headers.get('retry-after')) },
          );
        }
        return res;
      } catch (err) {
        const canRetry =
          attempt < maxRetries &&
          !options.signal?.aborted &&
          (err instanceof ProviderHttpError
            ? err.retryable
            : isAbortError(err)
              ? retryOnTimeout
              : isNetworkError(err));
        if (!canRetry) throw err;
        const delay =
          err instanceof ProviderHttpError && err.retryAfterMs !== undefined
            ? Math.min(this.retry.maxDelayMs, err.retryAfterMs)
            : Math.min(
                this.retry.maxDelayMs,
                this.retry.baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100),
              );
        await sleep(delay, options.signal);
      }
    }
  }
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  return new HttpClient(options);
}

/** 兼容旧调用：绝对 URL + 可选 fetchImpl。 */
export async function fetchJson<T>(url: string, options: FetchJsonOptions = {}): Promise<T> {
  return createHttpClient(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}).json<T>(url, options);
}

export async function fetchText(url: string, options: FetchJsonOptions = {}): Promise<string> {
  return createHttpClient(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}).text(url, options);
}
