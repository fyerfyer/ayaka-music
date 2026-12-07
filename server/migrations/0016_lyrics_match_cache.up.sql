-- v16：歌词身份/查询计划缓存（只存元数据与判定，不存歌词正文）。
CREATE TABLE lyrics_match_cache (
  platform TEXT NOT NULL,
  id TEXT NOT NULL,
  metadata_hash TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  verdicts_json TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);
