/**
 * 会话持久化（migration v7：assistant-ui ThreadHistoryAdapter 行格式）。
 * 行形状：{ id, parent_id, format, content }；content 是 UIMessage without id 的 JSON。
 * 前端 ai-sdk 格式适配器与服务端 onEnd 的最终消息都按此格式写入，服务端不做 parts 合并。
 */
import { randomUUID } from 'node:crypto';
import type { DB } from '../store.js';
import { statusError } from '../errors.js';
import type { UIMessage } from 'ai';
import type { LlmChat } from '../llm/gateway.js';

const TITLE_MAX_LEN = 30;
export const MESSAGE_FORMAT = 'ai-sdk/v6';

export interface AgentThreadRow {
  id: string;
  title: string;
  archived: number;
  created_at: string;
  updated_at: string;
}

export interface AgentMessageRow {
  id: string;
  thread_id: string;
  parent_id: string | null;
  format: string;
  content: string;
  token_usage: string | null;
  created_at: string;
}

export interface MessageRowInput {
  id: string;
  parentId: string | null;
  format: string;
  content: unknown;
}

/** 把 UIMessage 转成 ThreadHistoryAdapter 行：content 不含 id。 */
export function toMessageRow(message: UIMessage, parentId: string | null): MessageRowInput {
  const { id, ...content } = message;
  return { id, parentId, format: MESSAGE_FORMAT, content };
}

/** 从 UI 消息提取可用于标题的文本（首个 text part 的前若干字符，不额外消耗 LLM）。 */
export function extractTitle(messages: UIMessage[], maxLen = TITLE_MAX_LEN): string {
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const part of m.parts) {
      if (part.type === 'text' && part.text) {
        const text = part.text.replace(/\s+/g, ' ').trim();
        if (text) return text.slice(0, maxLen);
      }
    }
    // 图片消息没有文本：给线程一个可读标题，避免侧栏出现空标题。
    if (m.parts.some((part) => part.type === 'file')) return '图片消息';
  }
  return '';
}

export class ThreadStore {
  private readonly stmts: ReturnType<ThreadStore['prepare']>;

  constructor(private readonly db: DB) {
    this.stmts = this.prepare();
  }

  private prepare() {
    return {
      listActiveThreads: this.db.prepare(
        `SELECT * FROM agent_threads WHERE archived = 0 ORDER BY updated_at DESC`,
      ),
      listAllThreads: this.db.prepare(`SELECT * FROM agent_threads ORDER BY updated_at DESC`),
      // 空草稿会话（无消息）复用：新会话按钮幂等——已存在草稿就聚焦它，不另建
      latestEmptyThread: this.db.prepare(
        `SELECT t.* FROM agent_threads t
         WHERE t.archived = 0 AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.thread_id = t.id)
         ORDER BY t.created_at DESC LIMIT 1`,
      ),
      insertThread: this.db.prepare(`INSERT INTO agent_threads (id, title) VALUES (?, ?)`),
      insertThreadIgnore: this.db.prepare(`INSERT OR IGNORE INTO agent_threads (id, title) VALUES (?, ?)`),
      touchThread: this.db.prepare(`UPDATE agent_threads SET updated_at = datetime('now') WHERE id = ?`),
      renameThread: this.db.prepare(`UPDATE agent_threads SET title = ?, updated_at = datetime('now') WHERE id = ?`),
      setArchived: this.db.prepare(`UPDATE agent_threads SET archived = ?, updated_at = datetime('now') WHERE id = ?`),
      deleteThread: this.db.prepare(`DELETE FROM agent_threads WHERE id = ?`),
      getThread: this.db.prepare(`SELECT * FROM agent_threads WHERE id = ?`),
      // 按 rowid（插入序）而非 created_at：同一秒内多条消息的 created_at 相同，排序会乱
      listMessages: this.db.prepare(
        `SELECT * FROM agent_messages WHERE thread_id = ? ORDER BY rowid`,
      ),
      getMessage: this.db.prepare(
        `SELECT * FROM agent_messages WHERE thread_id = ? AND id = ?`,
      ),
      upsertMessage: this.db.prepare(
        `INSERT INTO agent_messages (id, thread_id, parent_id, format, content, token_usage)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(thread_id, id) DO UPDATE SET
           parent_id = excluded.parent_id,
           format = excluded.format,
           content = excluded.content,
           token_usage = COALESCE(excluded.token_usage, agent_messages.token_usage)`,
      ),
      deleteMessage: this.db.prepare(
        `DELETE FROM agent_messages WHERE thread_id = ? AND id = ?`,
      ),
    };
  }

  listThreads(includeArchived = false): AgentThreadRow[] {
    const stmt = includeArchived ? this.stmts.listAllThreads : this.stmts.listActiveThreads;
    return stmt.all() as unknown as AgentThreadRow[];
  }

  /** 建线程；reuseEmpty 时若已存在无消息的空草稿会话则直接复用（新会话按钮幂等，最多一个草稿）。 */
  createThread(title = '', reuseEmpty = false, id?: string): AgentThreadRow {
    if (reuseEmpty) {
      const existing = this.stmts.latestEmptyThread.get() as unknown as AgentThreadRow | undefined;
      if (existing) return existing;
    }
    const threadId = id ?? randomUUID();
    this.stmts.insertThreadIgnore.run(threadId, title);
    return this.stmts.getThread.get(threadId) as unknown as AgentThreadRow;
  }

  getThread(id: string): AgentThreadRow {
    const thread = this.stmts.getThread.get(id) as unknown as AgentThreadRow | undefined;
    if (!thread) throw statusError(404, `会话不存在: ${id}`);
    return thread;
  }

  /** 行格式读取（前端 ThreadHistoryAdapter.load 用；顺序按插入序）。 */
  listMessages(threadId: string): AgentMessageRow[] {
    this.getThread(threadId);
    return this.stmts.listMessages.all(threadId) as unknown as AgentMessageRow[];
  }

  /** 单条消息行（服务端续跑落库时保留已有 parent_id）。 */
  getMessage(threadId: string, id: string): AgentMessageRow | undefined {
    this.getThread(threadId);
    return this.stmts.getMessage.get(threadId, id) as unknown as AgentMessageRow | undefined;
  }

  /** 前端 append/update 共用：按 (thread_id, id) upsert。 */
  upsertMessage(threadId: string, input: MessageRowInput, tokenUsage?: unknown): void {
    this.getThread(threadId);
    this.db.transaction(() => {
      this.stmts.upsertMessage.run(
        input.id,
        threadId,
        input.parentId,
        input.format,
        JSON.stringify(input.content),
        tokenUsage ? JSON.stringify(tokenUsage) : null,
      );
      this.stmts.touchThread.run(threadId);
    })();
  }

  deleteMessages(threadId: string, ids: string[]): void {
    this.getThread(threadId);
    this.db.transaction(() => {
      for (const id of ids) this.stmts.deleteMessage.run(threadId, id);
      this.stmts.touchThread.run(threadId);
    })();
  }

  renameThread(id: string, title: string): void {
    this.getThread(id);
    this.stmts.renameThread.run(title, id);
  }

  setArchived(id: string, archived: boolean): void {
    this.getThread(id);
    this.stmts.setArchived.run(archived ? 1 : 0, id);
  }

  deleteThread(id: string): void {
    this.getThread(id);
    this.stmts.deleteThread.run(id);
  }

  /** chat 开始时确保线程存在（客户端 adapter 已 initialize，正常情况已存在）。 */
  ensureThread(id: string, fallbackTitle: string): AgentThreadRow {
    const existing = this.stmts.getThread.get(id) as unknown as AgentThreadRow | undefined;
    if (existing) return existing;
    return this.createThread(fallbackTitle, false, id);
  }

  /** 仅当标题为空时写入 fallback，避免覆盖用户重命名。 */
  ensureFallbackTitle(id: string, title: string): void {
    if (!title) return;
    const thread = this.getThread(id);
    if (!thread.title) this.stmts.renameThread.run(title, id);
  }
}

/**
 * 会话标题：LLM 一句话概括用户问题（仿 ChatGPT/Kimi 的异步标题更新）。
 * 失败（未配置/网络/超时）返回 null，由调用方回退首条用户消息截断。
 */
export async function generateThreadTitle(llm: LlmChat, raw: string): Promise<string | null> {
  try {
    const reply = await llm.chat(
      [
        {
          role: 'system',
          content:
            '把用户的问题概括成一个简短的会话标题：不超过 15 个字，只输出标题本身，不要输出任何其他内容。',
        },
        { role: 'user', content: raw.slice(0, 500) },
      ],
      { temperature: 0 },
    );
    const title = reply.trim().replace(/\s+/g, ' ').slice(0, 30);
    return title || null;
  } catch {
    return null;
  }
}
