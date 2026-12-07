-- v3：阶段 4 AI 助搜（agent 会话持久化：线程 + UI 消息部件整存整取）
CREATE TABLE agent_threads (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  archived    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE agent_messages (
  id           TEXT PRIMARY KEY,
  thread_id    TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  role         TEXT NOT NULL,
  parts        TEXT NOT NULL,
  token_usage  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_agent_messages_thread ON agent_messages(thread_id, created_at, id);
