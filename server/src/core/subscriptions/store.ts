/** 订阅域 SQLite 访问：人物组、来源、更新流；不做轮询与网络调用。 */
import type { DB } from '../store.js';
import { prepareCached } from '../library/prepare.js';
import type {
  SubscriptionGroupRow,
  SubscriptionRow,
  SubscriptionUpdateKind,
  SubscriptionUpdateRow,
  SubscriptionView,
} from './types.js';

function nowIso(): string {
  return new Date().toISOString();
}

export interface SubscriptionStatePatch {
  last_checked_at?: string | null;
  last_success_at?: string | null;
  last_published_at?: number | null;
  last_error?: string | null;
  error_count?: number;
  bootstrap_done?: number;
  next_check_at?: string | null;
}

export class SubscriptionStore {
  constructor(private readonly db: DB) {}

  // ---- groups ----

  createGroup(input: { name: string; cover?: string; description?: string }): SubscriptionGroupRow {
    const result = prepareCached(
      this.db,
      'INSERT INTO subscription_groups (name, cover, description) VALUES (?, ?, ?)')
      .run(input.name.trim(), input.cover ?? null, input.description ?? null);
    return this.getGroup(Number(result.lastInsertRowid))!;
  }

  getGroup(id: number): SubscriptionGroupRow | null {
    return (
      (prepareCached(this.db, 'SELECT * FROM subscription_groups WHERE id = ?').get(id) as
        | SubscriptionGroupRow
        | undefined) ?? null
    );
  }

  getGroupByName(name: string): SubscriptionGroupRow | null {
    return (
      (prepareCached(
        this.db,
        'SELECT * FROM subscription_groups WHERE name = ? COLLATE NOCASE')
        .get(name.trim()) as SubscriptionGroupRow | undefined) ?? null
    );
  }

  listGroups(): SubscriptionGroupRow[] {
    return prepareCached(
      this.db,
      'SELECT * FROM subscription_groups ORDER BY updated_at DESC, id DESC')
      .all() as SubscriptionGroupRow[];
  }

  updateGroup(
    id: number,
    fields: { name?: string; cover?: string | null; description?: string | null },
  ): SubscriptionGroupRow | null {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    if (fields.name !== undefined) {
      sets.push('name = @name');
      params.name = fields.name.trim();
    }
    if (fields.cover !== undefined) {
      sets.push('cover = @cover');
      params.cover = fields.cover;
    }
    if (fields.description !== undefined) {
      sets.push('description = @description');
      params.description = fields.description;
    }
    if (sets.length === 0) return this.getGroup(id);
    sets.push("updated_at = datetime('now')");
    prepareCached(this.db, `UPDATE subscription_groups SET ${sets.join(', ')} WHERE id = @id`).run(params);
    return this.getGroup(id);
  }

  deleteGroup(id: number): boolean {
    return prepareCached(this.db, 'DELETE FROM subscription_groups WHERE id = ?').run(id).changes > 0;
  }

  // ---- subscriptions ----

  addSubscription(input: {
    groupId: number | null;
    platform: string;
    kind: string;
    targetId: string;
    name: string;
    cover?: string;
    author?: string;
    description?: string;
    extra?: Record<string, unknown>;
    nextCheckAt?: string;
  }): SubscriptionRow {
    const result = prepareCached(
      this.db,
      `INSERT INTO subscriptions
           (group_id, platform, kind, target_id, name, cover, author, description, extra, next_check_at)
         VALUES
           (@groupId, @platform, @kind, @targetId, @name, @cover, @author, @description, @extra, @nextCheckAt)`,
      )
      .run({
        groupId: input.groupId,
        platform: input.platform,
        kind: input.kind,
        targetId: input.targetId,
        name: input.name,
        cover: input.cover ?? null,
        author: input.author ?? null,
        description: input.description ?? null,
        extra: input.extra ? JSON.stringify(input.extra) : null,
        nextCheckAt: input.nextCheckAt ?? nowIso(),
      });
    return this.getSubscription(Number(result.lastInsertRowid))!;
  }

  getSubscription(id: number): SubscriptionRow | null {
    return (
      (prepareCached(this.db, 'SELECT * FROM subscriptions WHERE id = ?').get(id) as
        | SubscriptionRow
        | undefined) ?? null
    );
  }

  getSubscriptionByTarget(platform: string, kind: string, targetId: string): SubscriptionRow | null {
    return (
      (prepareCached(
        this.db,
        'SELECT * FROM subscriptions WHERE platform = ? AND kind = ? AND target_id = ?')
        .get(platform, kind, targetId) as SubscriptionRow | undefined) ?? null
    );
  }

  listSubscriptions(): SubscriptionView[] {
    return prepareCached(
      this.db,
      `SELECT s.*, g.name AS group_name
         FROM subscriptions s
         LEFT JOIN subscription_groups g ON g.id = s.group_id
         ORDER BY s.created_at DESC, s.id DESC`,
      )
      .all() as SubscriptionView[];
  }

  listDueSubscriptions(now = nowIso()): SubscriptionView[] {
    return prepareCached(
      this.db,
      `SELECT s.*, g.name AS group_name
         FROM subscriptions s
         LEFT JOIN subscription_groups g ON g.id = s.group_id
         WHERE s.enabled = 1 AND (s.next_check_at IS NULL OR s.next_check_at <= ?)
         ORDER BY COALESCE(s.next_check_at, '') ASC, s.id ASC`,
      )
      .all(now) as SubscriptionView[];
  }

  updateSubscription(
    id: number,
    fields: {
      group_id?: number | null;
      name?: string;
      cover?: string | null;
      enabled?: boolean;
      next_check_at?: string | null;
    },
  ): SubscriptionView | null {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    if (fields.group_id !== undefined) {
      sets.push('group_id = @groupId');
      params.groupId = fields.group_id;
    }
    if (fields.name !== undefined) {
      sets.push('name = @name');
      params.name = fields.name;
    }
    if (fields.cover !== undefined) {
      sets.push('cover = @cover');
      params.cover = fields.cover;
    }
    if (fields.enabled !== undefined) {
      sets.push('enabled = @enabled');
      params.enabled = fields.enabled ? 1 : 0;
    }
    if (fields.next_check_at !== undefined) {
      sets.push('next_check_at = @nextCheckAt');
      params.nextCheckAt = fields.next_check_at;
    }
    if (sets.length === 0) return this.getSubscriptionView(id);
    sets.push("updated_at = datetime('now')");
    prepareCached(this.db, `UPDATE subscriptions SET ${sets.join(', ')} WHERE id = @id`).run(params);
    return this.getSubscriptionView(id);
  }

  getSubscriptionView(id: number): SubscriptionView | null {
    return (
      (prepareCached(
        this.db,
        `SELECT s.*, g.name AS group_name
           FROM subscriptions s
           LEFT JOIN subscription_groups g ON g.id = s.group_id
           WHERE s.id = ?`,
        )
        .get(id) as SubscriptionView | undefined) ?? null
    );
  }

  deleteSubscription(id: number): boolean {
    return prepareCached(this.db, 'DELETE FROM subscriptions WHERE id = ?').run(id).changes > 0;
  }

  saveState(id: number, patch: SubscriptionStatePatch): void {
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    const map: Array<[keyof SubscriptionStatePatch, string]> = [
      ['last_checked_at', 'last_checked_at'],
      ['last_success_at', 'last_success_at'],
      ['last_published_at', 'last_published_at'],
      ['last_error', 'last_error'],
      ['error_count', 'error_count'],
      ['bootstrap_done', 'bootstrap_done'],
      ['next_check_at', 'next_check_at'],
    ];
    for (const [key, column] of map) {
      if (patch[key] !== undefined) {
        sets.push(`${column} = @${column}`);
        params[column] = patch[key];
      }
    }
    if (sets.length === 0) return;
    sets.push("updated_at = datetime('now')");
    prepareCached(this.db, `UPDATE subscriptions SET ${sets.join(', ')} WHERE id = @id`).run(params);
  }

  // ---- updates ----

  insertUpdate(input: {
    subscription_id: number;
    group_id: number | null;
    platform: string;
    track_id: string;
    published_at: number | null;
    title: string;
    artist: string;
    cover: string | null;
    duration: number | null;
    work_key: string | null;
    duplicate_of: number | null;
    content_kind: SubscriptionUpdateKind;
    music_score: number;
    read_at: string | null;
  }): SubscriptionUpdateRow | null {
    const result = prepareCached(
      this.db,
      `INSERT INTO subscription_updates
           (subscription_id, group_id, platform, track_id, published_at, title, artist, cover,
            duration, work_key, duplicate_of, content_kind, music_score, read_at)
         VALUES
           (@subscription_id, @group_id, @platform, @track_id, @published_at, @title, @artist, @cover,
            @duration, @work_key, @duplicate_of, @content_kind, @music_score, @read_at)
         ON CONFLICT(subscription_id, platform, track_id) DO NOTHING`,
      )
      .run(input);
    if (result.changes === 0) return null;
    return (
      (prepareCached(
        this.db,
        `SELECT * FROM subscription_updates
           WHERE subscription_id = ? AND platform = ? AND track_id = ?`,
        )
        .get(input.subscription_id, input.platform, input.track_id) as
        | SubscriptionUpdateRow
        | undefined) ?? null
    );
  }

  /** 同组内最近的主更新，用于跨源 duplicate 判定。 */
  listRecentGroupPrimaries(groupId: number, limit = 100): SubscriptionUpdateRow[] {
    return prepareCached(
      this.db,
      `SELECT * FROM subscription_updates
         WHERE group_id = ? AND duplicate_of IS NULL
         ORDER BY COALESCE(published_at, 0) DESC, id DESC
         LIMIT ?`,
      )
      .all(groupId, limit) as SubscriptionUpdateRow[];
  }

  getUpdate(id: number): SubscriptionUpdateRow | null {
    return (
      (prepareCached(this.db, 'SELECT * FROM subscription_updates WHERE id = ?').get(id) as
        | SubscriptionUpdateRow
        | undefined) ?? null
    );
  }

  listUpdates(options: {
    groupId?: number;
    subscriptionId?: number;
    unreadOnly?: boolean;
    includeDuplicates?: boolean;
    limit?: number;
  } = {}): Array<
    SubscriptionUpdateRow & { group_name: string | null; subscription_name: string }
  > {
    const where: string[] = [];
    const params: Record<string, unknown> = { limit: options.limit ?? 100 };
    if (options.groupId !== undefined) {
      where.push('u.group_id = @groupId');
      params.groupId = options.groupId;
    }
    if (options.subscriptionId !== undefined) {
      where.push('u.subscription_id = @subscriptionId');
      params.subscriptionId = options.subscriptionId;
    }
    if (options.unreadOnly) where.push('u.read_at IS NULL');
    if (!options.includeDuplicates) where.push('u.duplicate_of IS NULL');
    return prepareCached(
      this.db,
      `SELECT u.*, g.name AS group_name, s.name AS subscription_name
         FROM subscription_updates u
         JOIN subscriptions s ON s.id = u.subscription_id
         LEFT JOIN subscription_groups g ON g.id = u.group_id
         ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY COALESCE(u.published_at, 0) DESC, u.id DESC
         LIMIT @limit`,
      )
      .all(params) as Array<SubscriptionUpdateRow & {
      group_name: string | null;
      subscription_name: string;
    }>;
  }

  listDuplicates(primaryId: number): SubscriptionUpdateRow[] {
    return prepareCached(
      this.db,
      'SELECT * FROM subscription_updates WHERE duplicate_of = ? ORDER BY id')
      .all(primaryId) as SubscriptionUpdateRow[];
  }

  /** 批量取多条主更新的重复项（更新流一页一次查询，替代逐条 listDuplicates）。 */
  listDuplicatesForPrimaries(primaryIds: readonly number[]): SubscriptionUpdateRow[] {
    if (primaryIds.length === 0) return [];
    const rows: SubscriptionUpdateRow[] = [];
    const chunkSize = 300;
    for (let offset = 0; offset < primaryIds.length; offset += chunkSize) {
      const chunk = primaryIds.slice(offset, offset + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      rows.push(
        ...(prepareCached(
          this.db,
          `SELECT * FROM subscription_updates WHERE duplicate_of IN (${placeholders}) ORDER BY id`,
        ).all(...chunk) as SubscriptionUpdateRow[]),
      );
    }
    return rows;
  }

  markRead(ids: number[], readAt: string | null = nowIso()): number {
    if (ids.length === 0) return 0;
    const placeholders = ids.map(() => '?').join(',');
    return prepareCached(
      this.db,
      `UPDATE subscription_updates SET read_at = ? WHERE id IN (${placeholders})`)
      .run(readAt, ...ids).changes;
  }

  markAllRead(options: { groupId?: number; subscriptionId?: number } = {}): number {
    const where: string[] = ['read_at IS NULL'];
    const params: unknown[] = [nowIso()];
    if (options.groupId !== undefined) {
      where.push('group_id = ?');
      params.push(options.groupId);
    }
    if (options.subscriptionId !== undefined) {
      where.push('subscription_id = ?');
      params.push(options.subscriptionId);
    }
    return prepareCached(
      this.db,
      `UPDATE subscription_updates SET read_at = ? WHERE ${where.join(' AND ')}`)
      .run(...params).changes;
  }

  unreadCounts(): Map<number | null, number> {
    const rows = prepareCached(
      this.db,
      `SELECT group_id, COUNT(*) AS count FROM subscription_updates
         WHERE read_at IS NULL AND duplicate_of IS NULL GROUP BY group_id`,
      )
      .all() as Array<{ group_id: number | null; count: number }>;
    return new Map(rows.map((row) => [row.group_id, row.count]));
  }

  /** 按来源统计未读数；overview 给每个来源附 unreadCount。 */
  unreadCountsBySubscription(): Map<number, number> {
    const rows = prepareCached(
      this.db,
      `SELECT subscription_id, COUNT(*) AS count FROM subscription_updates
         WHERE read_at IS NULL AND duplicate_of IS NULL GROUP BY subscription_id`,
    )
      .all() as Array<{ subscription_id: number; count: number }>;
    return new Map(rows.map((row) => [row.subscription_id, row.count]));
  }

  latestPublishedAt(groupId: number): number | null {
    const row = prepareCached(
      this.db,
      `SELECT MAX(COALESCE(published_at, 0)) AS latest FROM subscription_updates
         WHERE group_id = ? AND duplicate_of IS NULL`,
      )
      .get(groupId) as { latest: number | null };
    return row.latest && row.latest > 0 ? row.latest : null;
  }

  deleteOldUpdates(retentionDays: number): number {
    return prepareCached(
      this.db,
      `DELETE FROM subscription_updates
         WHERE read_at IS NOT NULL
           AND created_at < datetime('now', ?)`,
      )
      .run(`-${Math.max(1, Math.round(retentionDays))} days`).changes;
  }
}
