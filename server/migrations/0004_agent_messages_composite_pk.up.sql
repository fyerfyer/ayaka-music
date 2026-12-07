-- v4：agent_messages 主键从全局 id 放宽为 (thread_id, id) 复合主键。
-- 消息 id 只在线程内唯一（前端消息 id 为 UUID，但协议不保证全局唯一），
-- 全局主键会让不同线程里的同 id 消息在落库时撞 UNIQUE（跨线程撞 PK）。
CREATE TABLE agent_messages_new (
  id           TEXT NOT NULL,
  thread_id    TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,
  parts        TEXT NOT NULL,
  token_usage  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (thread_id, id)
);
INSERT INTO agent_messages_new SELECT id, thread_id, role, parts, token_usage, created_at FROM agent_messages;
DROP TABLE agent_messages;
ALTER TABLE agent_messages_new RENAME TO agent_messages;
CREATE INDEX idx_agent_messages_thread ON agent_messages(thread_id, created_at, id);
