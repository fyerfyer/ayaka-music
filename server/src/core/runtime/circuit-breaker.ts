/**
 * 每音源熔断：连续失败/超时达到阈值后短路一段时间；冷却结束后放一个探测请求。
 * 只用于搜索 fan-out 的可用性保护，不参与业务错误分类。
 */
export interface CircuitBreakerOptions {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
}

export interface CircuitSnapshot {
  state: 'closed' | 'open' | 'half-open';
  failures: number;
  openedAt: number | null;
  lastError: string | null;
}

interface Entry {
  failures: number;
  openedAt: number | null;
  probing: boolean;
  lastError: string | null;
}

export interface CircuitAdmission {
  allowed: boolean;
  /** 本次调用是否拿到了 half-open 探测名额（必须在 finally releaseProbe）。 */
  probe: boolean;
}

export class SourceCircuitBreaker {
  private readonly entries = new Map<string, Entry>();
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;

  constructor(options: CircuitBreakerOptions = {}) {
    this.threshold = Math.max(1, options.failureThreshold ?? 3);
    this.cooldownMs = Math.max(1, options.cooldownMs ?? 30_000);
    this.now = options.now ?? Date.now;
  }

  private entry(key: string): Entry {
    let hit = this.entries.get(key);
    if (!hit) {
      hit = { failures: 0, openedAt: null, probing: false, lastError: null };
      this.entries.set(key, hit);
    }
    return hit;
  }

  /** 是否允许发起请求；open 且冷却结束时进入 half-open 并只放一个探测。 */
  canRequest(key: string): boolean {
    return this.acquire(key).allowed;
  }

  /** 可区分“普通请求”和“half-open 探测”的入口；只有 probe=true 才需要 releaseProbe。 */
  acquire(key: string): CircuitAdmission {
    const entry = this.entry(key);
    if (entry.openedAt === null) return { allowed: true, probe: false };
    if (this.now() - entry.openedAt < this.cooldownMs) return { allowed: false, probe: false };
    if (entry.probing) return { allowed: false, probe: false };
    entry.probing = true;
    return { allowed: true, probe: true };
  }

  recordSuccess(key: string): void {
    this.entries.set(key, { failures: 0, openedAt: null, probing: false, lastError: null });
  }

  /**
   * 释放 half-open 探测名额（成功/失败/取消都要调用）。
   * 只清 probing，不改 failures/openedAt：探测被取消时仍保持 half-open，
   * 下一次请求可以重新拿到探测名额，不会卡死在 "probing=true"。
   */
  releaseProbe(key: string): void {
    const entry = this.entries.get(key);
    if (entry) entry.probing = false;
  }

  recordFailure(key: string, error: string): void {
    const entry = this.entry(key);
    entry.failures += 1;
    entry.lastError = error;
    entry.probing = false;
    if (entry.failures >= this.threshold) {
      entry.openedAt = this.now();
    }
  }

  snapshot(key: string): CircuitSnapshot {
    const entry = this.entry(key);
    const state =
      entry.openedAt === null
        ? 'closed'
        : this.now() - entry.openedAt >= this.cooldownMs
          ? 'half-open'
          : 'open';
    return {
      state,
      failures: entry.failures,
      openedAt: entry.openedAt,
      lastError: entry.lastError,
    };
  }

  reset(): void {
    this.entries.clear();
  }
}
