/**
 * 进程内缓存维护：启动后延迟清理 + 每日一次。
 * 只做磁盘文件清理，不碰 SQLite；本地封面引用由 Library 提供。
 */
import { getConfig } from '../../config/index.js';
import type { Library } from '../library/index.js';
import { getLogger } from '../logging.js';
import { pruneDiskCaches, type DiskCachePruneResult } from './disk-cache.js';

const log = getLogger('maintenance');
const DAY_MS = 24 * 60 * 60 * 1000;

export class CacheMaintenanceService {
  private timer: NodeJS.Timeout | null = null;
  private initial: NodeJS.Timeout | null = null;
  private lastResult: DiskCachePruneResult | null = null;
  private lastRunAt: string | null = null;

  constructor(
    private readonly library: Pick<Library, 'localCoverReferences'>,
    private readonly intervalMs = DAY_MS,
    private readonly initialDelayMs = 10_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.initial = setTimeout(() => {
      this.initial = null;
      void this.run('startup').catch((err: unknown) => log.warn({ err }, '启动缓存清理失败'));
    }, this.initialDelayMs);
    this.initial.unref?.();
    this.timer = setInterval(() => {
      void this.run('daily').catch((err: unknown) => log.warn({ err }, '每日缓存清理失败'));
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.initial) clearTimeout(this.initial);
    this.initial = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async run(reason: string): Promise<DiskCachePruneResult> {
    const dataDir = getConfig().app.dataDir;
    const result = await pruneDiskCaches({
      dataDir,
      referencedLocalCovers: () => this.library.localCoverReferences(),
    });
    this.lastResult = result;
    this.lastRunAt = new Date().toISOString();
    const removed = Object.values(result).reduce(
      (sum, item) => sum + item.removedFiles,
      0,
    );
    const bytes = Object.values(result).reduce(
      (sum, item) => sum + item.removedBytes,
      0,
    );
    log.info(
      { reason, removed, bytes, lastRunAt: this.lastRunAt },
      '磁盘缓存清理完成',
    );
    return result;
  }

  snapshot(): { lastRunAt: string | null; result: DiskCachePruneResult | null } {
    return { lastRunAt: this.lastRunAt, result: this.lastResult };
  }
}
