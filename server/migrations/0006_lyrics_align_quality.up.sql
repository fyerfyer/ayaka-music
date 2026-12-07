-- v6：歌词自动对齐质量标记（高置信锚定行数/总行数；NULL=从未对齐，0=对齐失败）
ALTER TABLE lyrics ADD COLUMN align_matched INTEGER;
ALTER TABLE lyrics ADD COLUMN align_total INTEGER;
