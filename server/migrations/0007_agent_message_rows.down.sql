-- 回滚 v7：先删除 run trace，再恢复 v4 的 parts 列格式。
DROP TABLE IF EXISTS agent_steps;
DROP TABLE IF EXISTS agent_runs;

CREATE TABLE agent_messages_old (
  id           TEXT NOT NULL,
  thread_id    TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,
  parts        TEXT NOT NULL,
  token_usage  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (thread_id, id)
);
INSERT INTO agent_messages_old (id, thread_id, role, parts, token_usage, created_at)
SELECT id, thread_id, json_extract(content, '$.role'), json_extract(content, '$.parts'), token_usage, created_at
FROM agent_messages;
DROP TABLE agent_messages;
ALTER TABLE agent_messages_old RENAME TO agent_messages;
CREATE INDEX idx_agent_messages_thread ON agent_messages(thread_id, created_at, id);
