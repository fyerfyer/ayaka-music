import type { UIMessage } from 'ai';
import { http } from './client';

/** 与 server agent_threads 表对齐；running：该会话有对话轮次在跑（服务端 running 标志）。 */
export interface AgentThread {
  id: string;
  title: string;
  archived: number;
  created_at: string;
  updated_at: string;
  running?: boolean;
}

/** assistant-ui ThreadHistoryAdapter 的行格式（content 是 UIMessage without id）。 */
export interface AgentMessageRow {
  id: string;
  parent_id: string | null;
  format: string;
  content: Omit<UIMessage, 'id'>;
  created_at?: string;
}

/** 服务端正在跑的轮次：新 tab / 刷新后据此恢复 resumable stream。 */
export interface AgentActiveRun {
  runId: string;
  streamId: string;
  startedAt: number;
}

export type AgentRunStatus =
  | 'running'
  | 'waiting_approval'
  | 'completed'
  | 'incomplete'
  | 'aborted'
  | 'failed';

export interface AgentRun {
  id: string;
  thread_id: string;
  status: AgentRunStatus;
  model: string | null;
  prompt_version: string | null;
  toolset_hash: string | null;
  started_at: string;
  finished_at: string | null;
  step_count: number;
  input_tokens: number | null;
  output_tokens: number | null;
  total_tokens: number | null;
  error: string | null;
  last_input_tokens?: number | null;
  cache_read_tokens?: number | null;
  reasoning_tokens?: number | null;
  context_budget_tokens?: number | null;
  context_window_tokens?: number | null;
  context_budget_source?: string | null;
  model_calls?: number | null;
  tool_calls?: number | null;
  compaction_count?: number | null;
}

export interface AgentStep {
  id: number;
  run_id: string;
  step_index: number;
  type: 'model' | 'tool' | 'compaction';
  name: string;
  status: 'ok' | 'error' | 'pending';
  latency_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  error: string | null;
  detail: string | null;
  cache_read_tokens?: number | null;
  reasoning_tokens?: number | null;
  output_bytes?: number | null;
  model_output_bytes?: number | null;
}

/** compaction step detail JSON 的解析结果（与 server CompactionEvent 对齐）。 */
export interface AgentCompactionDetail {
  stage: 'trim-tools' | 'drop-exchanges';
  trigger: 'pre-turn' | 'step' | 'summary';
  lastInputTokens: number;
  workingBudgetTokens: number;
  triggerTokens: number;
  hardLimitTokens: number | null;
  compressedToolResults: number;
  droppedMessages: number;
  keptRecentExchanges: number;
  summaryChars: number;
  validationErrors?: string[];
}

export interface AgentTrace {
  run: AgentRun;
  steps: AgentStep[];
}

export interface AgentThreadTrace {
  runs: AgentTrace[];
}

export const agentApi = {
  threads: () => http.get<{ threads: AgentThread[] }>('/api/agent/threads?includeArchived=true'),
  /** reuseEmpty：服务端复用已存在的空草稿会话（新会话按钮幂等，最多一个草稿） */
  createThread: (title = '', reuseEmpty = false) =>
    http.post<AgentThread>('/api/agent/threads', { title, reuseEmpty }),
  thread: (id: string) =>
    http.get<{ thread: AgentThread }>(`/api/agent/threads/${encodeURIComponent(id)}`),
  messages: (id: string) =>
    http.get<{ messages: AgentMessageRow[]; activeRun?: AgentActiveRun | null }>(
      `/api/agent/threads/${encodeURIComponent(id)}/messages`,
    ),
  appendMessage: (id: string, row: Omit<AgentMessageRow, 'created_at'>) =>
    http.post<{ ok: true }>(`/api/agent/threads/${encodeURIComponent(id)}/messages`, row),
  deleteMessages: (id: string, ids: string[]) =>
    http.del<{ ok: true }>(`/api/agent/threads/${encodeURIComponent(id)}/messages`, { ids }),
  threadRuns: (id: string) =>
    http.get<{ runs: AgentRun[] }>(`/api/agent/threads/${encodeURIComponent(id)}/runs`),
  threadTrace: (id: string) =>
    http.get<AgentThreadTrace>(`/api/agent/threads/${encodeURIComponent(id)}/trace?limit=50`),
  runTrace: (runId: string) =>
    http.get<AgentTrace>(`/api/agent/runs/${encodeURIComponent(runId)}/trace`),
  title: (id: string, text: string) =>
    http.post<{ title: string }>(`/api/agent/threads/${encodeURIComponent(id)}/title`, { text }),
  renameThread: (id: string, title: string) =>
    http.patch<{ ok: true }>(`/api/agent/threads/${encodeURIComponent(id)}`, { title }),
  archiveThread: (id: string, archived: boolean) =>
    http.patch<{ ok: true }>(`/api/agent/threads/${encodeURIComponent(id)}`, { archived }),
  deleteThread: (id: string) => http.del<{ ok: true }>(`/api/agent/threads/${encodeURIComponent(id)}`),
};
