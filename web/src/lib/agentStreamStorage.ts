/**
 * 按线程作用域的 resumable stream id 存储。
 * key 必须用稳定线程标识（remoteId ?? 本地 id）：新会话发送时 chat id 还是 __LOCALID_*，
 * 页面重新挂载后会变成 remoteId，用 chat id 当 key 会直接丢失正在跑的 stream。
 *
 * 监听器是模块级全局集合：ThreadHistoryAdapter.load() 发现 activeRun 后可以 seed，
 * WS run-finished 也可以 clear，正在运行的 runtime 都能收到通知并重新读取。
 */
import type { ResumableClientStorage } from '@assistant-ui/react-ai-sdk';

const PREFIX = 'ayaka-agent-stream';
const LEGACY_LOCAL_PREFIX = `${PREFIX}:__LOCALID_`;

const listeners = new Set<() => void>();

function keyOf(threadId: string | undefined): string | null {
  return threadId ? `${PREFIX}:${threadId}` : null;
}

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 单个订阅者异常不影响其他 runtime
    }
  }
}

export function readAgentStreamId(threadId: string | undefined): string | null {
  const key = keyOf(threadId);
  if (!key) return null;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeAgentStreamId(threadId: string | undefined, streamId: string): void {
  const key = keyOf(threadId);
  if (!key) return;
  try {
    if (sessionStorage.getItem(key) === streamId) return;
    sessionStorage.setItem(key, streamId);
  } catch {
    // sessionStorage 不可用时仅失去断线续传，不影响正常对话
    return;
  }
  notify();
}

function removeAgentStreamId(threadId: string | undefined): void {
  const key = keyOf(threadId);
  if (!key) return;
  let removed = false;
  try {
    removed = sessionStorage.getItem(key) !== null;
    sessionStorage.removeItem(key);
  } catch {
    return;
  }
  if (removed) notify();
}

/** activeRun 发现后注入 stream id（新 tab / 刷新 / sessionStorage 丢失）。 */
export function seedAgentStreamId(threadId: string | undefined, streamId: string): void {
  writeAgentStreamId(threadId, streamId);
}

/** run 结束、用户停止时清理，避免完成态再次 replay。 */
export function clearAgentStreamId(threadId: string | undefined): void {
  removeAgentStreamId(threadId);
}

/** 旧版本把 stream id 存在临时 __LOCALID_* 下，这些 key 已无法对应到远程线程。 */
export function pruneLegacyAgentStreamIds(): void {
  try {
    let removed = false;
    for (let i = sessionStorage.length - 1; i >= 0; i -= 1) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(LEGACY_LOCAL_PREFIX)) {
        sessionStorage.removeItem(key);
        removed = true;
      }
    }
    if (removed) notify();
  } catch {
    // ignore
  }
}

export function createThreadScopedResumableStorage(
  resolveKey?: () => string | undefined,
): ResumableClientStorage {
  const keyFor = (threadId?: string): string | undefined => resolveKey?.() ?? threadId;
  return {
    getStreamId(threadId?: string): string | null {
      return readAgentStreamId(keyFor(threadId));
    },
    setStreamId(id: string, threadId?: string): void {
      writeAgentStreamId(keyFor(threadId), id);
    },
    clear(threadId?: string): void {
      removeAgentStreamId(keyFor(threadId));
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
