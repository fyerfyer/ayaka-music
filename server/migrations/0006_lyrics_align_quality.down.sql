-- v6 回滚：移除对齐质量列（better-sqlite3 12.x 自带 SQLite 支持 DROP COLUMN）
ALTER TABLE lyrics DROP COLUMN align_matched;
ALTER TABLE lyrics DROP COLUMN align_total;
