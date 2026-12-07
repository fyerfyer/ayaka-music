/**
 * assistant-ui 线程适配器：
 * - RemoteThreadListAdapter 管线程元数据（list/initialize/rename/archive/delete/title）；
 * - ThreadHistoryAdapter 管每线程消息（{id,parent_id,format,content} 行格式）。
 * 服务端在流结束时落最终 assistant；前端仍负责 user/审批/分支/删除的幂等写入。
 * 每次 load 都回源 SQLite，不做跨挂载缓存（旧缓存会把 mid-run 的 user-only 快照盖在最终回答上）。
 */
import { useMemo } from 'react';
import { useAui, type RemoteThreadListAdapter, type ThreadHistoryAdapter } from '@assistant-ui/react';
import { createAssistantStream } from 'assistant-stream';
import type { ThreadMessage } from '@assistant-ui/react';
import type { UIMessage } from 'ai';
import { agentApi, type AgentMessageRow } from '../../api/agent';
import {
  clearAgentStreamId,
  seedAgentStreamId,
} from '../../lib/agentStreamStorage';

/** 从消息行里读 assistant 的 runId（服务端 messageMetadata 写入）。 */
function rowRunId(row: AgentMessageRow): string | undefined {
  const content = row.content as { role?: string; metadata?: { runId?: unknown } };
  return content.role === 'assistant' && typeof content.metadata?.runId === 'string'
    ? content.metadata.runId
    : undefined;
}

function extractTitleText(messages: readonly ThreadMessage[]): string {
  for (const message of messages) {
    if (message.role !== 'user') continue;
    for (const part of message.content) {
      if (part.type === 'text' && part.text.trim()) {
        return part.text.replace(/\s+/g, ' ').trim().slice(0, 500);
      }
    }
    if ('attachments' in message && Array.isArray(message.attachments) && message.attachments.length > 0) {
      return '图片消息';
    }
  }
  return '';
}

/** 每个线程 runtime 注入一次；aui 作用域保证拿到当前线程 remoteId。 */
export function useAgentThreadAdapters() {
  const aui = useAui();
  const history = useMemo<ThreadHistoryAdapter>(
    () => ({
      async load() {
        return { messages: [] };
      },
      async append() {
        // useChatRuntime 的 AI SDK 路径只走 withFormat，顶层方法仅为类型要求
      },
      withFormat: ((rawFmt: any) => {
        // withFormat 的泛型由运行时决定；这里固定成 AI SDK UIMessage 行格式。
        const fmt = rawFmt as {
          format: string;
          encode(item: { parentId: string | null; message: UIMessage }): Record<string, unknown>;
          decode(stored: {
            id: string;
            parent_id: string | null;
            format: string;
            content: Record<string, unknown>;
          }): { parentId: string | null; message: UIMessage };
          getId(message: UIMessage): string;
        };
        return {
          async load() {
            const remoteId = aui.threadListItem.getState().remoteId;
            if (!remoteId) return { messages: [] };
            const { messages, activeRun } = await agentApi.messages(remoteId);
            if (activeRun) {
              // 服务端已有这轮 assistant 行（落库与 run-finished 之间的极短窗口）：
              // 直接用 DB 历史，清掉 stream id，避免完成态再 replay 一遍。
              const persisted = messages.some((row) => rowRunId(row) === activeRun.runId);
              if (persisted) clearAgentStreamId(remoteId);
              else seedAgentStreamId(remoteId, activeRun.streamId);
            }
            const decoded = messages.map((row) =>
              fmt.decode({
                id: row.id,
                parent_id: row.parent_id,
                format: row.format,
                content: row.content as Record<string, unknown>,
              }),
            );
            return { messages: decoded, headId: decoded.at(-1)?.message.id ?? null };
          },
          async append(item: any) {
            const { remoteId } = await aui.threadListItem.initialize();
            const row: AgentMessageRow = {
              id: fmt.getId(item.message),
              parent_id: item.parentId,
              format: fmt.format,
              content: fmt.encode(item) as Omit<UIMessage, 'id'>,
            };
            await agentApi.appendMessage(remoteId, row);
          },
          async update(item: any, localMessageId: string) {
            const { remoteId } = await aui.threadListItem.initialize();
            const row: AgentMessageRow = {
              id: fmt.getId(item.message) || localMessageId,
              parent_id: item.parentId,
              format: fmt.format,
              content: fmt.encode(item) as Omit<UIMessage, 'id'>,
            };
            await agentApi.appendMessage(remoteId, row);
          },
          async delete(items: any[]) {
            const remoteId = aui.threadListItem.getState().remoteId;
            if (!remoteId || items.length === 0) return;
            const ids = items.map((item) => fmt.getId(item.message));
            await agentApi.deleteMessages(remoteId, ids);
          },
        };
      }) as ThreadHistoryAdapter['withFormat'],
    }),
    [aui],
  );
  return useMemo(() => ({ history }), [history]);
}

export const agentThreadListAdapter: RemoteThreadListAdapter = {
  async list() {
    const { threads } = await agentApi.threads();
    return {
      threads: threads.map((thread) => ({
        remoteId: thread.id,
        status: thread.archived ? 'archived' : 'regular',
        title: thread.title || undefined,
        lastMessageAt: new Date(thread.updated_at),
      })),
    };
  },
  async initialize() {
    const thread = await agentApi.createThread('', false);
    return { remoteId: thread.id };
  },
  async rename(remoteId, newTitle) {
    await agentApi.renameThread(remoteId, newTitle);
  },
  async archive(remoteId) {
    await agentApi.archiveThread(remoteId, true);
    clearAgentStreamId(remoteId);
  },
  async unarchive(remoteId) {
    await agentApi.archiveThread(remoteId, false);
  },
  async delete(remoteId) {
    await agentApi.deleteThread(remoteId);
    clearAgentStreamId(remoteId);
  },
  async fetch(remoteId) {
    const { thread } = await agentApi.thread(remoteId);
    return {
      remoteId: thread.id,
      status: thread.archived ? 'archived' : 'regular',
      title: thread.title || undefined,
      lastMessageAt: new Date(thread.updated_at),
    };
  },
  async generateTitle(remoteId, messages) {
    return createAssistantStream(async (controller) => {
      const { title } = await agentApi.title(remoteId, extractTitleText(messages));
      if (title) controller.appendText(title);
    });
  },
  unstable_useAdapters: useAgentThreadAdapters,
};
