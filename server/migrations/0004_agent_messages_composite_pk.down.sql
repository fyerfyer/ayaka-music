-- 回滚 v4：恢复 agent_messages.id 全局主键。
-- 注意：v4 之后的合法数据若存在跨线程同 id 消息，本回滚会失败（INSERT 撞主键），属预期。
CREATE TABLE agent_messages_old (
  id           TEXT PRIMARY KEY,
  thread_id    TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,
  parts        TEXT NOT NULL,
  token_usage  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO agent_messages_old SELECT id, thread_id, role, parts, token_usage, created_at FROM agent_messages;
DROP TABLE agent_messages;
ALTER TABLE agent_messages_old RENAME TO agent_messages;
CREATE INDEX idx_agent_messages_thread ON agent_messages(thread_id, created_at, id);
