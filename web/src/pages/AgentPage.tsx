import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AssistantRuntimeProvider, useAui, useRemoteThreadListRuntime } from '@assistant-ui/react';
import { useChatRuntime, AssistantChatTransport } from '@assistant-ui/react-ai-sdk';
import { useSearchParams } from 'react-router-dom';
import { lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { AgentChat } from '../components/agent/AgentChat';
import { ThreadSidebar } from '../components/agent/ThreadSidebar';
import { agentThreadListAdapter } from '../components/agent/threadAdapter';
import {
  createThreadScopedResumableStorage,
  pruneLegacyAgentStreamIds,
} from '../lib/agentStreamStorage';
import { onAgentRunEvent, useAgentRunsStore } from '../store/player';
import { musicImageAttachmentAdapter } from '../components/agent/imageAttachment';
import type { UIMessage } from 'ai';

/** 上次查看的会话 remoteId：刷新/返回 /agent 时恢复选中。 */
const LAST_THREAD_KEY = 'ayaka-agent-current-thread';

function readLastThreadId(): string | undefined {
  try {
    return sessionStorage.getItem(LAST_THREAD_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeLastThreadId(id: string | undefined): void {
  try {
    if (id) sessionStorage.setItem(LAST_THREAD_KEY, id);
    else sessionStorage.removeItem(LAST_THREAD_KEY);
  } catch {
    // sessionStorage 不可用时静默降级
  }
}

/**
 * 图片 base64 会随 UIMessage 历史增长；每次 chat 只把最近两条 user 消息里的图片发给模型，
 * 更早的图片仍保留在 SQLite/UI 历史中（刷新后仍可见），但不重复占用请求体与视觉 token。
 */
function trimOldImageParts(messages: UIMessage[]): UIMessage[] {
  const totalUsers = messages.reduce((count, message) => count + (message.role === 'user' ? 1 : 0), 0);
  let userSeen = 0;
  return messages.map((message) => {
    if (message.role !== 'user') return message;
    userSeen += 1;
    if (totalUsers - userSeen < 2) return message;
    if (!message.parts.some((part) => part.type === 'file')) return message;
    return {
      ...message,
      parts: message.parts.map((part) =>
        part.type === 'file'
          ? ({ type: 'text', text: '[图片已省略]' } as UIMessage['parts'][number])
          : part,
      ),
    };
  });
}

/** 每个线程一个 AI SDK chat；transport 由 useChatRuntime 按 AssistantChatTransport 克隆隔离。 */
function useAgentChatRuntime() {
  const aui = useAui();
  // storage key 必须跨 remount 稳定：新会话的 chat id 是 __LOCALID_*，initialize 后才是 remoteId。
  // ref 每次 render 更新，storage 实例本身保持稳定，避免流式 chunk 触发 transport 重建。
  const threadKeyRef = useRef<string | undefined>(undefined);
  const listItem = aui.threadListItem.getState();
  threadKeyRef.current = listItem.remoteId ?? listItem.id;

  // transport/storage 必须是稳定实例：放在 render 体内会导致每个流式 chunk 都重建
  // transport + 重新订阅 resumable storage，既浪费又容易丢 pending stream id。
  const transport = useMemo(
    () =>
      new AssistantChatTransport({
        api: '/api/agent/chat',
        prepareSendMessagesRequest: ({ id, messages, body, trigger, messageId, requestMetadata }) => ({
          body: {
            ...body,
            id,
            messages: trimOldImageParts(messages),
            trigger,
            messageId,
            metadata: requestMetadata,
          },
        }),
        resumable: {
          storage: createThreadScopedResumableStorage(() => threadKeyRef.current),
          resumeApi: (streamId) => `/api/agent/chat/resume/${encodeURIComponent(streamId)}`,
        },
      }),
    [],
  );
  return useChatRuntime({
    adapters: { attachments: musicImageAttachmentAdapter },
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });
}

/** 一轮 run 结束后刷新线程列表（标题/运行中标志由服务端更新）。 */
function AgentRunWatcher() {
  const aui = useAui();
  useEffect(
    () =>
      onAgentRunEvent((payload) => {
        if (payload.type === 'run-finished' || payload.type === 'thread-title') {
          void aui.threads.reload();
        }
      }),
    [aui],
  );
  return null;
}

/**
 * 会话切换的 threadId 唯一写入方是 useRemoteThreadListRuntime 的 onThreadIdChange。
 * 不能再额外读 threadListItem.remoteId 回写 URL：切换过渡期它会短暂滞后，
 * 与受控 threadId 形成"旧→新→旧"死循环（实测 scrollHeight 在两个会话间反复跳）。
 */

/**
 * Agent 页：assistant-ui RemoteThreadList 接管线程列表/新建/切换/重命名/删除；
 * 消息与审批都是 UIMessage parts，最终回答由服务端在 onEnd 落库，
 * 前端 ThreadHistoryAdapter 负责迁移/审批/分支/删除的幂等写入。
 */
export function AgentPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [threadId, setThreadId] = useState<string | undefined>(
    () => searchParams.get('thread') ?? readLastThreadId(),
  );

  // 浏览器返回/刷新/从频道页返回时，URL 里的 thread 是唯一事实源。
  useEffect(() => {
    const next = searchParams.get('thread') ?? undefined;
    if (next && next !== threadId) setThreadId(next);
  }, [searchParams, threadId]);

  // 从 sessionStorage 恢复的旧会话也写回 URL，保证刷新/分享/新标签页都能回到同一会话。
  useEffect(() => {
    if (!threadId || searchParams.get('thread') === threadId) return;
    const params = new URLSearchParams(searchParams);
    params.set('thread', threadId);
    setSearchParams(params, { replace: true });
  }, [searchParams, setSearchParams, threadId]);

  const onThreadIdChange = useCallback(
    (id: string | undefined) => {
      // 忽略新建草稿的 undefined：保留上次会话，刷新后恢复；真正的新会话在 initialize 后带 remoteId 回写
      if (!id) return;
      setThreadId(id);
      writeLastThreadId(id);
      const params = new URLSearchParams(searchParams);
      params.set('thread', id);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  const runtime = useRemoteThreadListRuntime({
    runtimeHook: useAgentChatRuntime,
    adapter: agentThreadListAdapter,
    threadId,
    onThreadIdChange,
  });

  useEffect(() => {
    pruneLegacyAgentStreamIds();
  }, []);

  const streaming = useAgentRunsStore((s) => Object.keys(s.running).length > 0);
  useEffect(() => {
    document.body.classList.toggle('agent-streaming', streaming);
    return () => document.body.classList.remove('agent-streaming');
  }, [streaming]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <AgentRunWatcher />
      <div className="agent-page">
        <ThreadSidebar />
        <div className="agent-chat-area">
          <AgentChat />
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}
