-- v5 回滚：移除歌词时间轴偏移列（better-sqlite3 12.x 自带 SQLite ≥3.45 支持 DROP COLUMN）
ALTER TABLE lyrics DROP COLUMN offset_ms;
