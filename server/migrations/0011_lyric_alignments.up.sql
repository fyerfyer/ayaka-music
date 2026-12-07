-- v11：歌词原始三轨与自动对齐产物分离。
-- 旧实现把对齐结果直接覆写 lyrics.lrc/tlyric/romalrc，重新对齐会叠加误差、也无法还原；
-- 从现在起 lyrics 只存原始歌词，lyric_alignments 存当前对齐产物（可删除还原）。
CREATE TABLE lyric_alignments (
  platform        TEXT NOT NULL,
  id              TEXT NOT NULL,
  lrc             TEXT NOT NULL,
  tlyric          TEXT,
  romalrc         TEXT,
  model           TEXT NOT NULL,
  device          TEXT NOT NULL,
  compute_type    TEXT NOT NULL,
  language        TEXT,
  separate        INTEGER NOT NULL DEFAULT 0,
  matched         INTEGER NOT NULL,
  total           INTEGER NOT NULL,
  anchors_json    TEXT NOT NULL,
  slope           REAL NOT NULL DEFAULT 1,
  intercept       REAL NOT NULL DEFAULT 0,
  audio_source    TEXT,
  elapsed_ms      INTEGER,
  algorithm_version INTEGER NOT NULL DEFAULT 2,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);

-- 旧质量列只服务于“覆写后”的模型，新模型从 lyric_alignments 读取
ALTER TABLE lyrics DROP COLUMN align_matched;
ALTER TABLE lyrics DROP COLUMN align_total;
