-- v1：阶段 1 后半基础表（lyrics / subscriptions 留待对应阶段）
CREATE TABLE tracks (
  platform    TEXT NOT NULL,
  id          TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  artist      TEXT NOT NULL DEFAULT '',
  album       TEXT,
  cover       TEXT,
  duration    REAL,
  type        TEXT,
  extra       TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);

CREATE TABLE playlists (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE playlist_items (
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  id          TEXT NOT NULL,
  position    INTEGER NOT NULL,
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (playlist_id, platform, id)
);
CREATE INDEX idx_playlist_items_order ON playlist_items(playlist_id, position);

CREATE TABLE downloads (
  id          TEXT PRIMARY KEY,
  platform    TEXT NOT NULL,
  track_id    TEXT NOT NULL,
  quality     TEXT NOT NULL DEFAULT 'standard',
  status      TEXT NOT NULL DEFAULT 'pending',
  path        TEXT,
  error       TEXT,
  progress    REAL NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_downloads_status ON downloads(status);
CREATE INDEX idx_downloads_track ON downloads(platform, track_id);

CREATE TABLE history (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  platform    TEXT NOT NULL,
  track_id    TEXT NOT NULL,
  played_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_history_played_at ON history(played_at);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
