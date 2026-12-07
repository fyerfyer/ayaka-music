-- v20 down：恢复 recommend trace 表（仅用于回滚旧版本）。
CREATE TABLE recommendation_runs (
  id                TEXT PRIMARY KEY,
  thread_id         TEXT,
  query             TEXT NOT NULL,
  mode              TEXT NOT NULL,
  intent_json       TEXT NOT NULL,
  profile_hash      TEXT NOT NULL,
  algorithm_version TEXT NOT NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE recommendation_items (
  run_id        TEXT NOT NULL REFERENCES recommendation_runs(id) ON DELETE CASCADE,
  platform      TEXT NOT NULL,
  track_id      TEXT NOT NULL,
  rank          INTEGER NOT NULL,
  score         REAL NOT NULL,
  reasons_json  TEXT NOT NULL,
  exploration   INTEGER NOT NULL DEFAULT 0,
  selected      INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (run_id, platform, track_id)
);

CREATE INDEX idx_recommendation_items_track
  ON recommendation_items(platform, track_id);
