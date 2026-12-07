/**
 * 简单 TTL 内存缓存：聚合搜索结果等短时效数据复用，减少上游请求与延迟。
 * 插入序淘汰（超出上限时删最旧），now 可注入以便单测。
 */

export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): boolean;
  clear(): void;
  /** 当前条目数（测试断言用） */
  readonly size: number;
}

export function createTtlCache<T>(
  ttlMs: number,
  options: { maxEntries?: number; now?: () => number } = {},
): TtlCache<T> {
  const maxEntries = options.maxEntries ?? 200;
  const now = options.now ?? Date.now;
  // Map 迭代保持插入序，超限时从头删最旧
  const store = new Map<string, { at: number; value: T }>();

  return {
    get(key: string): T | undefined {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (ttlMs > 0 && now() - hit.at > ttlMs) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T): void {
      store.delete(key); // 刷新插入序
      store.set(key, { at: now(), value });
      while (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
    },
    delete(key: string): boolean {
      return store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    get size(): number {
      return store.size;
    },
  };
}
