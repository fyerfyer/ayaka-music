-- v13：本地音频曲风画像缓存（Essentia + Discogs-EffNet）。
-- 一行对应一首曲目；profile_json 不含 embedding，embedding 单独存 BLOB（1280 float32）。
CREATE TABLE track_audio_profiles (
  platform        TEXT NOT NULL,
  id              TEXT NOT NULL,
  profile_json    TEXT NOT NULL,
  embedding       BLOB,
  audio_hash      TEXT,
  model_version   TEXT NOT NULL,
  clip_seconds    REAL,
  analyzed_at     TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (platform, id)
);
