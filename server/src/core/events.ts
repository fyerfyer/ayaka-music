import { EventEmitter } from 'node:events';

/**
 * 进程内事件总线：player / queue / download / library / lyrics / agent 状态变化经此广播，
 * WebSocket 层订阅后推给前端（本阶段用 ws 客户端验证）。
 * lyrics 事件为服务端异步歌词获取完成后的回推（REST 先返回 loading）；
 * agent 事件为对话轮次开始/结束（threadId），侧栏"运行中"状态的数据源。
 */
export const events = new EventEmitter();
events.setMaxListeners(50);

export interface EventMap {
  player: unknown;
  queue: unknown;
  download: unknown;
  library: unknown;
  lyrics: unknown;
  'lyrics-align': {
    platform: string;
    id: string;
    stage: 'audio' | 'separate' | 'transcribe' | 'align' | 'done' | 'error' | string;
    progress: number;
    message?: string;
  };
  agent: {
    type: 'run-started' | 'run-finished' | 'thread-title';
    threadId: string;
    runId?: string;
  };
  'local-scan': {
    scanId: string;
    status: 'walking' | 'parsing' | 'done' | 'error' | 'canceled';
    total: number;
    processed: number;
    added: number;
    updated: number;
    skipped: number;
    missing: number;
    errors: string[];
    startedAt: number;
    finishedAt: number | null;
  };
  'lyrics-batch': {
    jobId: string;
    scope: 'local' | 'downloads' | 'all';
    status: 'running' | 'done' | 'canceled' | 'failed';
    total: number;
    done: number;
    matched: number;
    skipped: number;
    failed: number;
    current?: string;
    error?: string;
  };
  subscription:
    | {
        type: 'new-updates' | 'polled';
        subscriptionId: number;
        groupId: number | null;
        added?: number;
        unread?: number;
        error?: string;
      }
    | { type: 'changed'; subscriptionId?: number; groupId?: number | null };
}

export function emitEvent<T extends keyof EventMap>(type: T, payload: EventMap[T]): void {
  events.emit(type, payload);
}
