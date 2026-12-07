-- 本地音乐索引：路径是唯一事实源，曲目仍写 tracks(platform='local', id=hash(path))。
CREATE TABLE local_files (
  id          TEXT PRIMARY KEY,
  path        TEXT NOT NULL UNIQUE,
  track_id    TEXT NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  mtime_ms    INTEGER NOT NULL DEFAULT 0,
  missing     INTEGER NOT NULL DEFAULT 0,
  cover_path  TEXT,
  lyrics_path TEXT,
  scanned_at  TEXT NOT NULL DEFAULT (datetime('now')),
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_local_files_track ON local_files(track_id);
CREATE INDEX idx_local_files_missing ON local_files(missing);
