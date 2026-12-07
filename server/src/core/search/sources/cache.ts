/**
 * 音源级短 TTL 缓存 + single-flight。
 *
 * 只缓存单源原始结果，不缓存聚合后的 SearchResult：seed/profile/limit 都不影响
 * 单源 payload，因此不同消费者可以安全复用；排序/过滤每次重跑（纯函数、成本低）。
 *
 * single-flight 语义：共享 load 使用独立的 load deadline 与 AbortSignal，
 * 不绑定第一个调用者（也不绑定任何一个调用者）的 deadline。等待者各自用自己的
 * signal 退出；最后一个等待者退出时才中止共享 load，避免一次短 deadline 请求
 * 把其他长 deadline 请求的加载一起取消。
 */
import type { SearchPageResult, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeText } from '../text/normalize.js';

export interface CachedSourceResult {
  items: SearchPageResult['data'];
  isEnd: boolean;
  at: number;
}

export interface SourceCacheOptions {
  ttlMs: number;
  now?: () => number;
  maxEntries?: number;
  /** 共享 load 的独立上限；等待者都退出后会提前中止。 */
  loadTimeoutMs?: number;
}

export interface SourceKeyOptions {
  sort?: string;
  publishedAfter?: number;
  publishedBefore?: number;
  /** 只要单集时插件返回的 payload 不同（不附带频道/补搜），必须进入缓存键。 */
  episodesOnly?: boolean;
}

export interface SourceLoadOptions {
  /** 本次调用者的取消信号；只影响这个等待者，不会取消共享 load。 */
  signal?: AbortSignal;
}

interface Flight {
  controller: AbortController;
  promise: Promise<Omit<CachedSourceResult, 'at'>>;
  timer: NodeJS.Timeout | undefined;
  waiters: number;
  settled: boolean;
}

export class SourceCache {
  private readonly store = new Map<string, CachedSourceResult>();
  private readonly flights = new Map<string, Flight>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly loadTimeoutMs: number;

  constructor(options: SourceCacheOptions) {
    this.ttlMs = Math.max(0, options.ttlMs);
    this.now = options.now ?? Date.now;
    this.maxEntries = Math.max(1, options.maxEntries ?? 500);
    this.loadTimeoutMs = Math.max(1, options.loadTimeoutMs ?? 60_000);
  }

  key(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    options: SourceKeyOptions = {},
  ): string {
    const sort = options.sort ?? '';
    const after = options.publishedAfter ?? '';
    const before = options.publishedBefore ?? '';
    const episodesOnly = options.episodesOnly ? 'episodes' : '';
    return `${platform}|${type}|${page}|${sort}|${after}|${before}|${episodesOnly}|${normalizeText(query)}`;
  }

  get(key: string): CachedSourceResult | undefined {
    if (this.ttlMs <= 0) return undefined;
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.store.delete(key);
      return undefined;
    }
    return hit;
  }

  set(key: string, result: Omit<CachedSourceResult, 'at'>): void {
    if (this.ttlMs <= 0) return;
    this.store.delete(key);
    this.store.set(key, { ...result, at: this.now() });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  /**
   * 命中缓存直接返回；miss 时同 key 的并发 load 共享一次真实请求。
   * loader 返回 null 表示不缓存（错误/超时）；共享 load 的 signal 由独立
   * deadline 控制，等待者 abort 只影响自己。
   */
  async load(
    key: string,
    loader: (
      signal: AbortSignal,
      /** 共享 load 的独立 deadline（不跟随任何一个调用者的 deadline）。 */
      deadlineAt: number,
    ) => Promise<Omit<CachedSourceResult, 'at'> | null>,
    options: SourceLoadOptions = {},
  ): Promise<{ value: Omit<CachedSourceResult, 'at'>; cached: boolean }> {
    const hit = this.get(key);
    if (hit) return { value: hit, cached: true };

    let flight = this.flights.get(key);
    if (flight?.controller.signal.aborted) {
      // 已经没有等待者/独立 deadline 已到：不能把新调用者挂到一个必失败的共享 load 上。
      this.flights.delete(key);
      flight = undefined;
    }
    if (!flight) {
      const controller = new AbortController();
      const deadlineAt = this.now() + this.loadTimeoutMs;
      const entry: Flight = {
        controller,
        promise: undefined as unknown as Promise<Omit<CachedSourceResult, 'at'>>,
        timer: undefined,
        waiters: 0,
        settled: false,
      };
      entry.timer = setTimeout(
        () => controller.abort(new Error('共享音源 load 超时')),
        this.loadTimeoutMs,
      );
      entry.promise = Promise.resolve()
        .then(() => loader(controller.signal, deadlineAt))
        .then((loaded) => {
          if (!loaded) throw new Error('empty source result');
          this.set(key, loaded);
          return loaded;
        })
        .finally(() => {
          entry.settled = true;
          if (entry.timer) clearTimeout(entry.timer);
          if (this.flights.get(key) === entry) this.flights.delete(key);
        });
      // 最后一个等待者退出会 abort 共享 load；无人 await 时不要留下 unhandled rejection。
      entry.promise.catch(() => undefined);
      this.flights.set(key, entry);
      flight = entry;
    }

    flight.waiters += 1;
    try {
      const value = await this.waitFor(flight, options.signal);
      return { value, cached: false };
    } finally {
      flight.waiters -= 1;
      if (flight.waiters <= 0 && !flight.settled) {
        flight.controller.abort(new Error('没有等待者'));
      }
    }
  }

  private waitFor(
    flight: Flight,
    signal?: AbortSignal,
  ): Promise<Omit<CachedSourceResult, 'at'>> {
    if (!signal) return flight.promise;
    const abortReason = (): Error =>
      signal.reason instanceof Error ? signal.reason : new Error('音源加载已取消');
    if (signal.aborted) return Promise.reject(abortReason());
    return new Promise((resolve, reject) => {
      const cleanup = (): void => signal.removeEventListener('abort', onAbort);
      const onAbort = (): void => {
        cleanup();
        reject(abortReason());
      };
      signal.addEventListener('abort', onAbort, { once: true });
      flight.promise.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (err: unknown) => {
          cleanup();
          reject(err);
        },
      );
    });
  }

  clear(): void {
    this.store.clear();
    for (const flight of this.flights.values()) {
      flight.controller.abort(new Error('缓存已清空'));
    }
    this.flights.clear();
  }

  get size(): number {
    return this.store.size;
  }

  /** 当前共享 load 数（测试断言用）。 */
  get inflight(): number {
    return this.flights.size;
  }
}
