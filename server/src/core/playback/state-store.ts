import type { DB } from '../store.js';
import type { PlayMode, PlayQueueState, QueueEntry } from '../queue.js';

const PLAY_MODES: readonly PlayMode[] = ['repeat-all', 'repeat-one', 'shuffle'];

interface PlayerStateRow {
  queue_json: string;
  cursor: number;
  mode: string;
  played_json: string;
  shuffle_history_json: string;
  current_platform: string | null;
  current_id: string | null;
  volume: number;
}

export interface LoadedPlaybackState {
  queue: PlayQueueState | null;
  current: { platform: string; id: string } | null;
  volume: number;
}

export interface PersistedPlayerState {
  currentPlatform: string | null;
  currentId: string | null;
  volume: number;
}

/** 旧版本可能写入 sequential；循环-only 模型统一回落到列表循环。 */
export function normalizePlayMode(raw: unknown): PlayMode {
  if (raw === 'sequential') return 'repeat-all';
  return PLAY_MODES.includes(raw as PlayMode) ? (raw as PlayMode) : 'repeat-all';
}

function parseStringArray(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parseEntries(raw: string): QueueEntry[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      if (typeof item !== 'object' || item === null) return [];
      const entry = item as Record<string, unknown>;
      if (
        typeof entry.uid !== 'string' ||
        typeof entry.platform !== 'string' ||
        typeof entry.id !== 'string' ||
        !entry.uid ||
        !entry.platform ||
        !entry.id
      ) {
        return [];
      }
      return [{ uid: entry.uid, platform: entry.platform, id: entry.id }];
    });
  } catch {
    return [];
  }
}

function clampVolume(raw: unknown): number {
  const value = typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 100;
  return Math.min(150, Math.max(0, value));
}

/**
 * 播放现场持久化（migration 0028）：单行 player_state。
 * 队列/模式/随机状态单独保存，播放器当前曲目与音量单独更新，
 * 避免每次音量变化重写整份队列 JSON。播放位置不持久化（恢复后从 0:00 暂停）。
 */
export class PlaybackStateStore {
  private readonly selectRow;
  private readonly saveQueueRow;
  private readonly savePlayerRow;
  private readonly deleteRow;

  constructor(private readonly db: DB) {
    this.selectRow = db.prepare('SELECT * FROM player_state WHERE id = 1');
    this.saveQueueRow = db.prepare(`
      INSERT INTO player_state (
        id, queue_json, cursor, mode, played_json, shuffle_history_json, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        queue_json = excluded.queue_json,
        cursor = excluded.cursor,
        mode = excluded.mode,
        played_json = excluded.played_json,
        shuffle_history_json = excluded.shuffle_history_json,
        updated_at = datetime('now')
    `);
    this.savePlayerRow = db.prepare(`
      INSERT INTO player_state (id, current_platform, current_id, volume, updated_at)
      VALUES (1, ?, ?, ?, datetime('now'))
      ON CONFLICT(id) DO UPDATE SET
        current_platform = excluded.current_platform,
        current_id = excluded.current_id,
        volume = excluded.volume,
        updated_at = datetime('now')
    `);
    this.deleteRow = db.prepare('DELETE FROM player_state WHERE id = 1');
  }

  load(): LoadedPlaybackState | null {
    const row = this.selectRow.get() as PlayerStateRow | undefined;
    if (!row) return null;

    const entries = parseEntries(row.queue_json);
    const mode = normalizePlayMode(row.mode);
    let cursor = Number.isInteger(row.cursor) ? row.cursor : -1;
    if (entries.length === 0) cursor = -1;
    else cursor = Math.min(Math.max(cursor, -1), entries.length - 1);

    const uids = new Set(entries.map((entry) => entry.uid));
    const playedInRound = parseStringArray(row.played_json).filter((uid) => uids.has(uid));
    const shuffleHistory = parseStringArray(row.shuffle_history_json).filter((uid) => uids.has(uid));

    const currentPlatform = typeof row.current_platform === 'string' && row.current_platform ? row.current_platform : null;
    const currentId = typeof row.current_id === 'string' && row.current_id ? row.current_id : null;
    const current = currentPlatform && currentId ? { platform: currentPlatform, id: currentId } : null;

    return {
      queue: {
        entries,
        cursor,
        mode,
        playedInRound,
        shuffleHistory,
      },
      current,
      volume: clampVolume(row.volume),
    };
  }

  saveQueue(state: PlayQueueState): void {
    this.saveQueueRow.run(
      JSON.stringify(state.entries),
      state.cursor,
      state.mode,
      JSON.stringify(state.playedInRound),
      JSON.stringify(state.shuffleHistory),
    );
  }

  savePlayer(state: PersistedPlayerState): void {
    this.savePlayerRow.run(state.currentPlatform, state.currentId, clampVolume(state.volume));
  }

  clear(): void {
    this.deleteRow.run();
  }
}
