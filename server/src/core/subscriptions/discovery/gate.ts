/** 发现请求的串行节流 + deadline；搜索和预览各用一个实例。 */
export class RequestGate {
  private lastAt = 0;

  constructor(
    private readonly gapMs: number,
    private readonly deadlineAt: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 等到允许发下一个请求；超出 deadline 返回 false。 */
  async ready(): Promise<boolean> {
    const now = this.now();
    const wait = Math.max(0, this.lastAt + this.gapMs - now);
    if (now + wait > this.deadlineAt) return false;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastAt = this.now();
    return true;
  }

  remainingMs(): number {
    return Math.max(0, this.deadlineAt - this.now());
  }
}
