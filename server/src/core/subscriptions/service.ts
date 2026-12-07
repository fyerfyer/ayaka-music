/** 订阅应用服务：人物组、来源增删改、更新流视图与手动检查。 */
import type { MusicItem, SubscriptionTargetDetail } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import { statusError } from '../errors.js';
import { emitEvent } from '../events.js';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import type {
  AddSubscriptionInput,
  ImportableSubscriptionTarget,
  SubscriptionGroupView,
  SubscriptionImportResult,
  SubscriptionOverview,
  SubscriptionSourceView,
  SubscriptionUpdateRow,
  SubscriptionUpdateView,
  SubscriptionView,
} from './types.js';
import type { PollResult, SubscriptionPoller } from './poller.js';
import type { SubscriptionStore } from './store.js';

export interface SubscriptionServiceDeps {
  store: SubscriptionStore;
  manager: PluginManager;
  library: Library;
  poller?: SubscriptionPoller;
}

function toTrack(row: SubscriptionUpdateRow): MusicItem {
  return {
    platform: row.platform,
    id: row.track_id,
    title: row.title,
    artist: row.artist,
    ...(row.cover ? { cover: row.cover } : {}),
    ...(row.duration !== null ? { duration: row.duration } : {}),
    ...(row.published_at !== null ? { publishedAt: row.published_at } : {}),
  };
}

export class SubscriptionService {
  constructor(private readonly deps: SubscriptionServiceDeps) {}

  overview(): SubscriptionOverview {
    const subscriptions = this.deps.store.listSubscriptions();
    const unread = this.deps.store.unreadCounts();
    const sourceUnread = this.deps.store.unreadCountsBySubscription();
    const withUnread = (subscription: SubscriptionView): SubscriptionSourceView => ({
      ...subscription,
      unreadCount: sourceUnread.get(subscription.id) ?? 0,
    });
    const groups = new Map<number, SubscriptionGroupView>();
    const standalone: SubscriptionSourceView[] = [];

    for (const subscription of subscriptions) {
      if (subscription.group_id === null) {
        standalone.push(withUnread(subscription));
        continue;
      }
      let group = groups.get(subscription.group_id);
      if (!group) {
        const row = this.deps.store.getGroup(subscription.group_id);
        if (!row) {
          standalone.push(withUnread(subscription));
          continue;
        }
        group = {
          id: row.id,
          name: row.name,
          cover: row.cover,
          description: row.description,
          targets: [],
          unreadCount: unread.get(row.id) ?? 0,
          latestPublishedAt: this.deps.store.latestPublishedAt(row.id),
        };
        groups.set(row.id, group);
      }
      group.targets.push(withUnread(subscription));
    }

    return {
      groups: [...groups.values()],
      standalone,
      unreadTotal: [...unread.values()].reduce((sum, count) => sum + count, 0),
    };
  }

  get(id: number): SubscriptionView {
    const row = this.deps.store.getSubscriptionView(id);
    if (!row) throw statusError(404, `订阅不存在: ${id}`);
    return row;
  }

  async add(input: AddSubscriptionInput): Promise<SubscriptionView> {
    if (!input.platform.trim() || !input.targetId.trim()) {
      throw statusError(400, '订阅需要 platform 与 targetId');
    }
    const kind = input.kind ?? this.deps.manager.subscriptionTargetKind(input.platform);
    if (!kind) throw statusError(400, `插件 ${input.platform} 未声明订阅能力`);
    const existing = this.deps.store.getSubscriptionByTarget(input.platform, kind, input.targetId);
    if (existing) {
      return this.deps.store.getSubscriptionView(existing.id) ?? { ...existing, group_name: null };
    }

    let groupId: number | null = input.groupId ?? null;
    if (groupId !== null) {
      if (!this.deps.store.getGroup(groupId)) throw statusError(404, `人物组不存在: ${groupId}`);
    } else if (input.groupName?.trim()) {
      const group =
        this.deps.store.getGroupByName(input.groupName) ??
        this.deps.store.createGroup({ name: input.groupName });
      groupId = group.id;
    }

    const row = this.deps.store.addSubscription({
      groupId,
      platform: input.platform,
      kind,
      targetId: input.targetId,
      name: input.name?.trim() || input.targetId,
      ...(input.cover ? { cover: input.cover } : {}),
      ...(input.author ? { author: input.author } : {}),
      ...(input.description ? { description: input.description } : {}),
      ...(input.extra ? { extra: input.extra } : {}),
    });
    // 新增订阅立即后台 bootstrap；首次内容会标已读，不产生未读洪水。
    void this.deps.poller?.checkOne(row.id).catch(() => undefined);
    emitEvent('subscription', { type: 'changed', subscriptionId: row.id, groupId: row.group_id });
    return this.deps.store.getSubscriptionView(row.id) ?? { ...row, group_name: null };
  }

  update(
    id: number,
    input: {
      name?: string;
      cover?: string | null;
      enabled?: boolean;
      groupId?: number | null;
      groupName?: string | null;
    },
  ): SubscriptionView {
    this.get(id);
    let groupId = input.groupId;
    if (input.groupName !== undefined) {
      if (input.groupName === null || input.groupName.trim() === '') {
        groupId = null;
      } else {
        const group =
          this.deps.store.getGroupByName(input.groupName) ??
          this.deps.store.createGroup({ name: input.groupName });
        groupId = group.id;
      }
    }
    if (groupId !== undefined && groupId !== null && !this.deps.store.getGroup(groupId)) {
      throw statusError(404, `人物组不存在: ${groupId}`);
    }
    const updated = this.deps.store.updateSubscription(id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.cover !== undefined ? { cover: input.cover } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(groupId !== undefined ? { group_id: groupId } : {}),
      ...(input.enabled === true ? { next_check_at: new Date().toISOString() } : {}),
    });
    if (!updated) throw statusError(404, `订阅不存在: ${id}`);
    emitEvent('subscription', { type: 'changed', subscriptionId: id, groupId: updated.group_id });
    return updated;
  }

  remove(id: number): boolean {
    const removed = this.deps.store.deleteSubscription(id);
    if (removed) emitEvent('subscription', { type: 'changed', subscriptionId: id });
    return removed;
  }

  /** 当前账号已订阅的频道 + 本地是否已添加（用于导入弹窗）。 */
  async importable(platform: string): Promise<ImportableSubscriptionTarget[]> {
    if (!this.deps.manager.subscriptionTargetKind(platform)) {
      throw statusError(400, `插件 ${platform} 未声明订阅能力`);
    }
    const targets = await this.deps.manager.listSubscriptionTargets(platform);
    return targets.map((target) => {
      const existing = this.deps.store.getSubscriptionByTarget(
        platform,
        target.kind,
        target.id,
      );
      return {
        ...target,
        alreadySubscribed: existing !== null,
        ...(existing ? { subscriptionId: existing.id } : {}),
      };
    });
  }

  /** 按频道链接/ID 解析订阅目标；找不到返回 null。 */
  async resolveTarget(
    platform: string,
    urlOrId: string,
  ): Promise<ImportableSubscriptionTarget | null> {
    if (!this.deps.manager.subscriptionTargetKind(platform)) {
      throw statusError(400, `插件 ${platform} 未声明订阅能力`);
    }
    const target = await this.deps.manager.resolveSubscriptionTarget(platform, urlOrId);
    if (!target) return null;
    const existing = this.deps.store.getSubscriptionByTarget(
      platform,
      target.kind,
      target.id,
    );
    return {
      ...target,
      alreadySubscribed: existing !== null,
      ...(existing ? { subscriptionId: existing.id } : {}),
    };
  }

  /**
   * 批量导入订阅：只写 subscriptions，不在循环里同步拉最新内容。
   * 导入完成后触发一次 poller.tick()，由它按 requestGapMs 串行 bootstrap，避免 30 个频道同时请求。
   */
  async importTargets(
    platform: string,
    targets: SubscriptionTargetDetail[],
  ): Promise<SubscriptionImportResult> {
    const defaultKind = this.deps.manager.subscriptionTargetKind(platform);
    if (!defaultKind) throw statusError(400, `插件 ${platform} 未声明订阅能力`);
    if (targets.length === 0) return { inserted: 0, skipped: 0, subscriptions: [] };

    let inserted = 0;
    let skipped = 0;
    const subscriptions: SubscriptionView[] = [];
    for (const target of targets) {
      const kind = target.kind ?? defaultKind;
      const existing = this.deps.store.getSubscriptionByTarget(platform, kind, target.id);
      if (existing) {
        skipped += 1;
        const view = this.deps.store.getSubscriptionView(existing.id);
        if (view) subscriptions.push(view);
        continue;
      }
      const row = this.deps.store.addSubscription({
        groupId: null,
        platform,
        kind,
        targetId: target.id,
        name: target.name.trim() || target.id,
        ...(target.cover ? { cover: target.cover } : {}),
        ...(target.author ? { author: target.author } : {}),
        ...(target.description ? { description: target.description } : {}),
        ...(target.extra ? { extra: target.extra } : {}),
      });
      inserted += 1;
      const view = this.deps.store.getSubscriptionView(row.id);
      if (view) subscriptions.push(view);
    }
    if (inserted > 0) {
      emitEvent('subscription', { type: 'changed' });
      // 后台串行 bootstrap；不阻塞导入请求。
      void this.deps.poller?.tick().catch(() => undefined);
    }
    return { inserted, skipped, subscriptions };
  }

  async checkOne(id: number): Promise<PollResult | null> {
    this.get(id);
    if (!this.deps.poller) throw statusError(503, '订阅轮询未启用');
    return this.deps.poller.checkOne(id, { manual: true });
  }

  async checkAll(): Promise<{ checked: number; inserted: number; unread: number; errors: number }> {
    if (!this.deps.poller) throw statusError(503, '订阅轮询未启用');
    const rows = this.deps.store.listSubscriptions().filter((row) => row.enabled === 1);
    let inserted = 0;
    let unread = 0;
    let errors = 0;
    const gap = getConfig().subscriptions.requestGapMs;
    for (const row of rows) {
      const result = await this.deps.poller.checkOne(row.id, { manual: true });
      if (!result) continue;
      inserted += result.inserted;
      unread += result.unread;
      if (result.error) errors += 1;
      if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
    }
    return { checked: rows.length, inserted, unread, errors };
  }

  updates(options: {
    groupId?: number;
    subscriptionId?: number;
    unreadOnly?: boolean;
    includeDuplicates?: boolean;
    limit?: number;
  } = {}): SubscriptionUpdateView[] {
    const rows = this.deps.store.listUpdates(options);
    const tracks = this.deps.library.getTracks(
      rows.map((row) => ({ platform: row.platform, id: row.track_id })),
    );
    const duplicateRows = this.deps.store.listDuplicatesForPrimaries(rows.map((row) => row.id));
    const duplicatesByPrimary = new Map<number, SubscriptionUpdateRow[]>();
    for (const duplicate of duplicateRows) {
      if (duplicate.duplicate_of === null) continue;
      const bucket = duplicatesByPrimary.get(duplicate.duplicate_of);
      if (bucket) bucket.push(duplicate);
      else duplicatesByPrimary.set(duplicate.duplicate_of, [duplicate]);
    }
    return rows.map((row, index) => {
      const track = tracks[index] ?? toTrack(row);
      const duplicates = duplicatesByPrimary.get(row.id) ?? [];
      return {
        ...row,
        track,
        source_count: 1 + duplicates.length,
        alternatives: duplicates.map((duplicate) => ({
          platform: duplicate.platform,
          subscription_id: duplicate.subscription_id,
          track_id: duplicate.track_id,
          title: duplicate.title,
          read_at: duplicate.read_at,
        })),
      };
    });
  }

  markRead(input: {
    ids?: number[];
    all?: boolean;
    groupId?: number;
    subscriptionId?: number;
  }): number {
    if (input.all) {
      return this.deps.store.markAllRead({
        ...(input.groupId !== undefined ? { groupId: input.groupId } : {}),
        ...(input.subscriptionId !== undefined ? { subscriptionId: input.subscriptionId } : {}),
      });
    }
    const ids = [...new Set(input.ids ?? [])];
    if (ids.length === 0) return 0;
    const expanded = new Set<number>(ids);
    for (const duplicate of this.deps.store.listDuplicatesForPrimaries(ids)) {
      expanded.add(duplicate.id);
    }
    return this.deps.store.markRead([...expanded]);
  }

  // ---- groups ----

  listGroups() {
    return this.deps.store.listGroups();
  }

  createGroup(input: { name: string; cover?: string; description?: string }) {
    if (!input.name.trim()) throw statusError(400, '人物组需要 name');
    const existing = this.deps.store.getGroupByName(input.name);
    if (existing) return existing;
    const group = this.deps.store.createGroup(input);
    emitEvent('subscription', { type: 'changed', groupId: group.id });
    return group;
  }

  updateGroup(
    id: number,
    input: { name?: string; cover?: string | null; description?: string | null },
  ) {
    if (!this.deps.store.getGroup(id)) throw statusError(404, `人物组不存在: ${id}`);
    if (input.name !== undefined) {
      const existing = this.deps.store.getGroupByName(input.name);
      if (existing && existing.id !== id) throw statusError(409, `人物组名称已存在: ${input.name}`);
    }
    const group = this.deps.store.updateGroup(id, input);
    emitEvent('subscription', { type: 'changed', groupId: id });
    return group;
  }

  deleteGroup(id: number): boolean {
    const removed = this.deps.store.deleteGroup(id);
    if (removed) emitEvent('subscription', { type: 'changed', groupId: id });
    return removed;
  }

  moveToGroup(subscriptionId: number, groupId: number | null): SubscriptionView {
    this.get(subscriptionId);
    if (groupId !== null && !this.deps.store.getGroup(groupId)) {
      throw statusError(404, `人物组不存在: ${groupId}`);
    }
    const updated = this.deps.store.updateSubscription(subscriptionId, { group_id: groupId });
    if (!updated) throw statusError(404, `订阅不存在: ${subscriptionId}`);
    emitEvent('subscription', { type: 'changed', subscriptionId, groupId });
    return updated;
  }
}
