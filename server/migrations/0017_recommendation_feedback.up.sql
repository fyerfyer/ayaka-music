-- v17：推荐运行 trace、曝光/行为事件与显式点赞/踩。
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

CREATE TABLE interaction_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id       TEXT,
  platform     TEXT NOT NULL,
  track_id     TEXT NOT NULL,
  event        TEXT NOT NULL,
  value        REAL,
  context_json TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_interaction_events_track
  ON interaction_events(platform, track_id, created_at);

CREATE INDEX idx_interaction_events_created
  ON interaction_events(created_at);

-- 兼容本机旧实验库：track_feedback 可能已存在（列名 id/source，sentiment ±1）。
-- 已存在时保留数据与旧 schema；新库按同一形状创建，代码统一按 id 列读取。
CREATE TABLE IF NOT EXISTS track_feedback (
  platform   TEXT NOT NULL,
  id         TEXT NOT NULL,
  sentiment  INTEGER NOT NULL CHECK (sentiment IN (-1, 1)),
  source     TEXT NOT NULL DEFAULT 'ui',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);

CREATE INDEX IF NOT EXISTS idx_track_feedback_updated
  ON track_feedback(updated_at);
