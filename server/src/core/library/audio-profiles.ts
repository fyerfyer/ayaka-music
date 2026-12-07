import type { DB } from '../store.js';
import type { AudioProfileRow } from './types.js';

export function getAudioProfile(db: DB, platform: string, id: string): AudioProfileRow | null {
  return (
    (db
      .prepare('SELECT * FROM track_audio_profiles WHERE platform = ? AND id = ?')
      .get(platform, id) as AudioProfileRow | undefined) ?? null
  );
}

export interface UpsertAudioProfileInput {
  platform: string;
  id: string;
  profile_json: string;
  embedding: Buffer | null;
  audio_hash: string | null;
  model_version: string;
  clip_seconds: number | null;
}

export function upsertAudioProfile(db: DB, row: UpsertAudioProfileInput): void {
  db.prepare(
    `INSERT INTO track_audio_profiles (
       platform, id, profile_json, embedding, audio_hash, model_version, clip_seconds, analyzed_at
     ) VALUES (
       @platform, @id, @profile_json, @embedding, @audio_hash, @model_version, @clip_seconds, datetime('now')
     )
     ON CONFLICT(platform, id) DO UPDATE SET
       profile_json = excluded.profile_json, embedding = excluded.embedding,
       audio_hash = excluded.audio_hash, model_version = excluded.model_version,
       clip_seconds = excluded.clip_seconds, analyzed_at = datetime('now')`,
  ).run(row);
}

export function deleteAudioProfile(db: DB, platform: string, id: string): boolean {
  return (
    db.prepare('DELETE FROM track_audio_profiles WHERE platform = ? AND id = ?').run(platform, id)
      .changes > 0
  );
}
