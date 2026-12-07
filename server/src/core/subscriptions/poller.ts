/** 订阅轮询：串行拉取、首次 bootstrap 已读、失败指数退避、同人物组跨源去重。 */
import type { SubscriptionTarget } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import type { Library } from '../library/index.js';
import { getLogger } from '../logging.js';
import type { PluginManager } from '../plugin-host/index.js';
import { emitEvent } from '../events.js';
import { classifySubscriptionItem, findDuplicate } from './dedupe.js';
import type { SubscriptionServiceConfig, SubscriptionView } from './types.js';
import type { SubscriptionStore } from './store.js';
import { workKey } from '../search/text/work.js';

const log = getLogger('subscriptions');

function nowIso(): string {
  return new Date().toISOString();
}

function addMinutes(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface SubscriptionPollerDeps {
  store: SubscriptionStore;
  manager: PluginManager;
  library: Library;
  config?: () => SubscriptionServiceConfig;
}

export interface PollResult {
  subscriptionId: number;
  platform: string;
  name: string;
  fetched: number;
  inserted: number;
  unread: number;
  duplicates: number;
  error?: string;
}

function configFromApp(): SubscriptionServiceConfig {
  return getConfig().subscriptions;
}

/** 把订阅行映射为插件协议目标；kind 由 manifest 推断，core 不写平台特判。 */
export function targetOf(row: SubscriptionView): SubscriptionTarget {
  return {
    platform: row.platform,
    kind: row.kind,
    id: row.target_id,
    name: row.name,
    ...(row.extra ? { extra: JSON.parse(row.extra) as Record<string, unknown> } : {}),
  };
}

export class SubscriptionPoller {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private readonly running = new Set<number>();

  constructor(private readonly deps: SubscriptionPollerDeps) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
    // 启动后给插件一点初始化时间，再跑一次到期订阅。
    setTimeout(() => void this.tick(), 15_000).unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private config(): SubscriptionServiceConfig {
    return this.deps.config?.() ?? configFromApp();
  }

  /** 扫描所有到期订阅；单并发，订阅之间保留请求间隔。 */
  async tick(): Promise<void> {
    if (this.ticking) return;
    const config = this.config();
    if (!config.enabled) return;
    this.ticking = true;
    try {
      const due = this.deps.store.listDueSubscriptions();
      for (const row of due) {
        if (!config.enabled) break;
        await this.checkOne(row.id).catch(() => undefined);
        if (config.requestGapMs > 0) await sleep(config.requestGapMs);
      }
      if (config.retentionDays > 0) {
        try {
          this.deps.store.deleteOldUpdates(config.retentionDays);
        } catch (err) {
          log.warn({ err }, '订阅更新保留期清理失败');
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  /** 手动/新增订阅立即检查；同一订阅正在检查时跳过。 */
  async checkOne(id: number, options: { manual?: boolean } = {}): Promise<PollResult | null> {
    if (this.running.has(id)) return null;
    const row = this.deps.store.getSubscriptionView(id);
    if (!row) return null;
    this.running.add(id);
    const config = this.config();
    const startedAt = Date.now();
    const bootstrap = !row.last_success_at;
    // 无 publishTime 的源：bootstrap 后第一次常规轮询是回填，全部标已读。
    const backfill = !bootstrap && !row.bootstrap_done;
    const limit = bootstrap ? config.bootstrapLimit : config.fetchLimit;
    const result: PollResult = {
      subscriptionId: row.id,
      platform: row.platform,
      name: row.name,
      fetched: 0,
      inserted: 0,
      unread: 0,
      duplicates: 0,
    };
    try {
      const page = await this.deps.manager.getLatestItems(targetOf(row), limit, {
        timeoutMs: Math.max(getConfig().plugins.timeoutMs, 30_000),
      });
      result.fetched = page.data.length;
      const now = nowIso();
      const previousWatermark = row.last_published_at ?? 0;
      let watermark = previousWatermark;
      const groupPrimaries = row.group_id ? this.deps.store.listRecentGroupPrimaries(row.group_id) : [];
      this.deps.library.upsertTracks(page.data);
      for (const item of page.data) {
        const { kind, score } = classifySubscriptionItem(item);
        const duplicate = row.group_id
          ? findDuplicate(item, groupPrimaries)
          : null;
        const isNew = item.publishedAt === undefined
          ? !bootstrap && !backfill
          : item.publishedAt > previousWatermark;
        const unread = !bootstrap && !duplicate && isNew;
        const inserted = this.deps.store.insertUpdate({
          subscription_id: row.id,
          group_id: row.group_id,
          platform: item.platform,
          track_id: item.id,
          published_at: item.publishedAt ?? null,
          title: item.title,
          artist: item.artist ?? '',
          cover: item.cover ?? null,
          duration: item.duration ?? null,
          work_key: workKey(item),
          duplicate_of: duplicate?.primary.id ?? null,
          content_kind: kind,
          music_score: score,
          read_at: unread ? null : now,
        });
        if (!inserted) continue;
        result.inserted += 1;
        if (unread) result.unread += 1;
        if (duplicate) result.duplicates += 1;
        else if (row.group_id) groupPrimaries.unshift(inserted);
        if (item.publishedAt !== undefined) watermark = Math.max(watermark, item.publishedAt);
      }
      this.deps.store.saveState(row.id, {
        last_checked_at: now,
        last_success_at: now,
        last_error: null,
        error_count: 0,
        bootstrap_done: bootstrap ? row.bootstrap_done : 1,
        last_published_at: watermark > 0 ? watermark : null,
        next_check_at: addMinutes(config.pollIntervalMin * 60_000),
      });
      if (result.inserted > 0) {
        emitEvent('subscription', {
          type: result.unread > 0 ? 'new-updates' : 'polled',
          subscriptionId: row.id,
          groupId: row.group_id,
          added: result.inserted,
          unread: result.unread,
        });
      }
      log.info(
        {
          subscriptionId: row.id,
          platform: row.platform,
          fetched: result.fetched,
          inserted: result.inserted,
          unread: result.unread,
          duplicates: result.duplicates,
          ms: Date.now() - startedAt,
          manual: options.manual === true,
        },
        '订阅检查完成',
      );
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errorCount = (row.error_count ?? 0) + 1;
      const backoffMin = [30, 60, 120, 360][Math.min(errorCount - 1, 3)]!;
      this.deps.store.saveState(row.id, {
        last_checked_at: nowIso(),
        last_error: message,
        error_count: errorCount,
        next_check_at: addMinutes(backoffMin * 60_000),
      });
      result.error = message;
      emitEvent('subscription', {
        type: 'polled',
        subscriptionId: row.id,
        groupId: row.group_id,
        error: message,
      });
      log.warn({ subscriptionId: row.id, platform: row.platform, err: message }, '订阅检查失败');
      return result;
    } finally {
      this.running.delete(id);
    }
  }
}
