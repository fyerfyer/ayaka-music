ALTER TABLE lyrics ADD COLUMN match_confidence TEXT;
ALTER TABLE lyrics ADD COLUMN match_reason TEXT;
ALTER TABLE lyrics ADD COLUMN candidate_json TEXT;

CREATE TABLE IF NOT EXISTS lyrics_match_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  track_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  provider TEXT,
  provider_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_lyrics_match_feedback_track
  ON lyrics_match_feedback (platform, track_id, created_at);
