-- v7：agent_messages 适配 assistant-ui ThreadHistoryAdapter 行格式，并建立 Agent run trace。
-- 消息只存 UIMessage 编码结果（content = UIMessage without id），parent_id 支持编辑/重生成/分支。
-- 破坏性迁移：旧 parts 一次性包装为 {role, parts} 写进 content，随后删除旧列/旧表。
CREATE TABLE agent_messages_new (
  id           TEXT NOT NULL,
  thread_id    TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  parent_id    TEXT,
  format       TEXT NOT NULL DEFAULT 'ai-sdk/v6',
  content      TEXT NOT NULL,
  token_usage  TEXT,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (thread_id, id)
);
INSERT INTO agent_messages_new (id, thread_id, parent_id, format, content, token_usage, created_at)
SELECT id, thread_id, NULL, 'ai-sdk/v6', json_object('role', role, 'parts', json(parts)), token_usage, created_at
FROM agent_messages;
DROP TABLE agent_messages;
ALTER TABLE agent_messages_new RENAME TO agent_messages;
CREATE INDEX idx_agent_messages_thread ON agent_messages(thread_id, created_at, id);
CREATE INDEX idx_agent_messages_parent ON agent_messages(thread_id, parent_id);

-- 同一 v7 一并建立 Agent run trace（观测数据，不参与消息回放）。
CREATE TABLE agent_runs (
  id             TEXT PRIMARY KEY,
  thread_id      TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  status         TEXT NOT NULL,
  model          TEXT,
  prompt_version TEXT,
  started_at     TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at    TEXT,
  step_count     INTEGER NOT NULL DEFAULT 0,
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  total_tokens   INTEGER,
  error          TEXT
);
CREATE INDEX idx_agent_runs_thread ON agent_runs(thread_id, started_at DESC);

CREATE TABLE agent_steps (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id        TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step_index    INTEGER NOT NULL,
  type          TEXT NOT NULL,
  name          TEXT NOT NULL,
  status        TEXT NOT NULL,
  latency_ms    INTEGER,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  error         TEXT,
  detail        TEXT
);
CREATE INDEX idx_agent_steps_run ON agent_steps(run_id, step_index, id);
