-- v10 回滚：移除 toolset hash 列（better-sqlite3 12.x 自带 SQLite 支持 DROP COLUMN）
ALTER TABLE agent_runs DROP COLUMN toolset_hash;
