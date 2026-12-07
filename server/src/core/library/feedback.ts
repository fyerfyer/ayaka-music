import type { DB } from '../store.js';
import type { InteractionEventRow, TrackFeedbackRow } from './types.js';

export function upsertFeedback(
  db: DB,
  platform: string,
  trackId: string,
  sentiment: number,
  source = 'ui',
): void {
  const value = sentiment > 0 ? 1 : -1;
  db.prepare(
    `INSERT INTO track_feedback (platform, id, sentiment, source, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(platform, id) DO UPDATE SET
       sentiment = excluded.sentiment,
       source = excluded.source,
       updated_at = datetime('now')`,
  ).run(platform, trackId, value, source);
}

export function deleteFeedback(db: DB, platform: string, trackId: string): boolean {
  return (
    db.prepare('DELETE FROM track_feedback WHERE platform = ? AND id = ?').run(platform, trackId)
      .changes > 0
  );
}

export function getFeedback(db: DB, platform: string, trackId: string): TrackFeedbackRow | null {
  const row = db
    .prepare(
      `SELECT platform, id AS track_id, sentiment, source, created_at, updated_at
       FROM track_feedback WHERE platform = ? AND id = ?`,
    )
    .get(platform, trackId) as TrackFeedbackRow | undefined;
  return row ?? null;
}

export function listFeedback(db: DB, limit = 200): TrackFeedbackRow[] {
  return db
    .prepare(
      `SELECT platform, id AS track_id, sentiment, source, created_at, updated_at
       FROM track_feedback ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(limit) as TrackFeedbackRow[];
}

export interface RecordInteractionInput {
  platform: string;
  trackId: string;
  event: string;
  runId?: string;
  value?: number;
  context?: Record<string, unknown>;
}

export function recordInteraction(db: DB, input: RecordInteractionInput): void {
  db.prepare(
    `INSERT INTO interaction_events (run_id, platform, track_id, event, value, context_json)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    input.runId ?? null,
    input.platform,
    input.trackId,
    input.event,
    input.value ?? null,
    input.context ? JSON.stringify(input.context) : null,
  );
}

export function listInteractions(db: DB, limit = 200): InteractionEventRow[] {
  return db
    .prepare('SELECT * FROM interaction_events ORDER BY created_at DESC LIMIT ?')
    .all(limit) as InteractionEventRow[];
}
