/**
 * 进程内 single-flight：同一 key 的并发 load 共享一个 Promise。
 * load 结束（成功或失败）后立即删除条目，失败不会被永久记住。
 */
export interface SingleFlight<K, V> {
  run(key: K, load: () => Promise<V>): Promise<V>;
  readonly size: number;
}

export function createSingleFlight<K, V>(): SingleFlight<K, V> {
  const inflight = new Map<K, Promise<V>>();
  return {
    run(key, load) {
      const existing = inflight.get(key);
      if (existing) return existing;
      const promise = Promise.resolve()
        .then(load)
        .finally(() => {
          if (inflight.get(key) === promise) inflight.delete(key);
        });
      inflight.set(key, promise);
      return promise;
    },
    get size() {
      return inflight.size;
    },
  };
}
