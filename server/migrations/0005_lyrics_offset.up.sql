-- v5：歌词时间轴偏移（手动微调/自动对齐的校准值，毫秒；展示与点歌词跳转时应用）
ALTER TABLE lyrics ADD COLUMN offset_ms INTEGER NOT NULL DEFAULT 0;
