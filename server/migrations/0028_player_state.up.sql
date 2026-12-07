CREATE TABLE IF NOT EXISTS player_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  queue_json TEXT NOT NULL DEFAULT '[]',
  cursor INTEGER NOT NULL DEFAULT -1,
  mode TEXT NOT NULL DEFAULT 'repeat-all',
  played_json TEXT NOT NULL DEFAULT '[]',
  shuffle_history_json TEXT NOT NULL DEFAULT '[]',
  current_platform TEXT,
  current_id TEXT,
  volume INTEGER NOT NULL DEFAULT 100,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
