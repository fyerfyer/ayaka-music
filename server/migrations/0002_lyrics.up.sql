-- v2：阶段 3 歌词缓存（三轨分离存储 + AI 补翻标记）
CREATE TABLE lyrics (
  platform      TEXT NOT NULL,
  id            TEXT NOT NULL,
  lrc           TEXT,
  tlyric        TEXT,
  romalrc       TEXT,
  source        TEXT,
  ai_translated INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);
