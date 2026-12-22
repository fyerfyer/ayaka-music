/**
 * 工具层分页与结果池缓存公共件：页切片 + TTL/LRU 缓存。
 * 纯逻辑（注入 now），不认识具体工具/平台。
 */

export interface PageSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  nextPage?: number;
  total: number;
}

export function slicePage<T>(items: readonly T[], page: number, pageSize: number): PageSlice<T> {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const safePageSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 1;
  const total = items.length;
  const start = (safePage - 1) * safePageSize;
  const slice = items.slice(start, start + safePageSize);
  const hasMore = start + slice.length < total;
  return {
    items: slice,
    page: safePage,
    pageSize: safePageSize,
    hasMore,
    ...(hasMore ? { nextPage: safePage + 1 } : {}),
    total,
  };
}

export interface TtlLruOptions {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
}

interface TtlLruEntry<V> {
  value: V;
  expiresAt: number;
}

export class TtlLruCache<K, V> {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;
  private readonly entries = new Map<K, TtlLruEntry<V>>();

  constructor(options: TtlLruOptions) {
    this.ttlMs = options.ttlMs;
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries));
    this.now = options.now ?? Date.now;
  }

  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    // 命中刷新 LRU 顺序：删后重插移到 Map 尾部（最新）。
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: this.now() + this.ttlMs });
  }

  clear(): void {
    this.entries.clear();
  }
}
