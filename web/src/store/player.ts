import { create } from 'zustand';
import { notifications } from '@mantine/notifications';
import type {
  DownloadTask,
  LocalScanState,
  LyricsAlignEventPayload,
  LyricsEventPayload,
  PlayerSnapshot,
  QueueSnapshot,
} from '../api/types';
import { notifyError } from '../lib/notify';
import { clearAgentStreamId } from '../lib/agentStreamStorage';

interface PlayerStore {
  player: PlayerSnapshot | null;
  queue: QueueSnapshot | null;
  lastDownload: DownloadTask | null;
  connected: boolean;
}

/** 播放/队列/下载的实时状态：由 /ws 推送驱动（server api/ws.ts），组件不做轮询。 */
export const usePlayerStore = create<PlayerStore>(() => ({
  player: null,
  queue: null,
  lastDownload: null,
  connected: false,
}));

/** WS 'agent' 事件负载：对话轮次开始/结束（threadId）。 */
export interface AgentRunEvent {
  type: 'run-started' | 'run-finished' | 'thread-title';
  threadId: string;
  runId?: string;
}

/** 正在运行对话轮次的线程集合：侧栏"运行中"圆点与停止按钮的数据源（WS 实时；threads 接口的 running 标志兜底）。 */
export interface AgentRunState {
  /** run-started 事件里的 runId；旧事件缺省时仍可停止当前 run。 */
  runId?: string;
  startedAt: number;
}
export const useAgentRunsStore = create<{ running: Record<string, AgentRunState> }>(() => ({ running: {} }));

type LyricsEventHandler = (payload: LyricsEventPayload) => void;
const lyricsHandlers = new Set<LyricsEventHandler>();

export function onLyricsEvent(handler: LyricsEventHandler): () => void {
  lyricsHandlers.add(handler);
  return () => lyricsHandlers.delete(handler);
}

type LyricsAlignEventHandler = (payload: LyricsAlignEventPayload) => void;
const lyricsAlignHandlers = new Set<LyricsAlignEventHandler>();

export function onLyricsAlignEvent(handler: LyricsAlignEventHandler): () => void {
  lyricsAlignHandlers.add(handler);
  return () => lyricsAlignHandlers.delete(handler);
}

export interface LyricsBatchEvent {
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
}

type LocalScanEventHandler = (payload: LocalScanState) => void;
const localScanHandlers = new Set<LocalScanEventHandler>();
export function onLocalScanEvent(handler: LocalScanEventHandler): () => void {
  localScanHandlers.add(handler);
  return () => localScanHandlers.delete(handler);
}

type LyricsBatchEventHandler = (payload: LyricsBatchEvent) => void;
const lyricsBatchHandlers = new Set<LyricsBatchEventHandler>();
export function onLyricsBatchEvent(handler: LyricsBatchEventHandler): () => void {
  lyricsBatchHandlers.add(handler);
  return () => lyricsBatchHandlers.delete(handler);
}

type AgentRunEventHandler = (payload: AgentRunEvent) => void;
const agentRunHandlers = new Set<AgentRunEventHandler>();

/** 订阅对话轮次开始/结束（AgentPage 据此刷新当前线程详情）。 */
export function onAgentRunEvent(handler: AgentRunEventHandler): () => void {
  agentRunHandlers.add(handler);
  return () => agentRunHandlers.delete(handler);
}

export interface SubscriptionEvent {
  type: 'new-updates' | 'polled' | 'changed';
  subscriptionId?: number;
  groupId?: number | null;
  added?: number;
  unread?: number;
  error?: string;
}

type SubscriptionEventHandler = (payload: SubscriptionEvent) => void;
const subscriptionHandlers = new Set<SubscriptionEventHandler>();

/** 订阅轮询/更新事件：页面据此 invalidate 订阅与更新流查询。 */
export function onSubscriptionEvent(handler: SubscriptionEventHandler): () => void {
  subscriptionHandlers.add(handler);
  return () => subscriptionHandlers.delete(handler);
}

let ws: WebSocket | null = null;
let retryTimer: number | undefined;

/**
 * 进度快照每 500ms 重建一次 track 对象；字段没变时复用旧引用，
 * 避免只关心曲目元信息的组件（历史页、底栏封面）跟着进度重渲染。
 */
function sameTrack(
  left: PlayerSnapshot['track'],
  right: PlayerSnapshot['track'],
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.platform === right.platform &&
    left.id === right.id &&
    left.title === right.title &&
    left.artist === right.artist &&
    left.cover === right.cover &&
    left.duration === right.duration &&
    left.source === right.source &&
    left.type === right.type &&
    JSON.stringify(left.extra ?? null) === JSON.stringify(right.extra ?? null)
  );
}

export function connectPlayerWs(): void {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onmessage = (ev: MessageEvent<string>) => {
    let msg: { type: string; payload: unknown };
    try {
      msg = JSON.parse(ev.data) as { type: string; payload: unknown };
    } catch {
      return;
    }
    if (msg.type === 'player') {
      const snapshot = msg.payload as PlayerSnapshot;
      // 自动连播/重试失败只在 WS 快照里带 error（REST 已返回过的不再提示）：
      // 不上屏用户就不知道为何停播（如风控告警、坏链跳下一首）
      if (snapshot.error) notifyError('播放失败', snapshot.error);
      const previous = usePlayerStore.getState().player;
      const track =
        previous?.track && sameTrack(previous.track, snapshot.track)
          ? previous.track
          : snapshot.track;
      usePlayerStore.setState({ player: { ...snapshot, track } });
    } else if (msg.type === 'queue') {
      usePlayerStore.setState({ queue: msg.payload as QueueSnapshot });
    } else if (msg.type === 'download') {
      usePlayerStore.setState({ lastDownload: msg.payload as DownloadTask });
    } else if (msg.type === 'lyrics') {
      const payload = msg.payload as LyricsEventPayload;
      for (const handler of lyricsHandlers) handler(payload);
    } else if (msg.type === 'lyrics-align') {
      const payload = msg.payload as LyricsAlignEventPayload;
      for (const handler of lyricsAlignHandlers) handler(payload);
    } else if (msg.type === 'local-scan') {
      const payload = msg.payload as LocalScanState;
      for (const handler of localScanHandlers) handler(payload);
    } else if (msg.type === 'lyrics-batch') {
      const payload = msg.payload as LyricsBatchEvent;
      for (const handler of lyricsBatchHandlers) handler(payload);
    } else if (msg.type === 'agent') {
      const payload = msg.payload as AgentRunEvent;
      // 结束的 run 已完成服务端落库，再 resume 只会重放旧字节流。
      // 不能在 run-started 清理：WS 事件可能晚于本轮响应头到达，会误清刚写入的新 stream id。
      if (payload.type === 'run-finished') {
        clearAgentStreamId(payload.threadId);
      }
      useAgentRunsStore.setState((s) => {
        const running = { ...s.running };
        if (payload.type === 'run-started') {
          running[payload.threadId] = {
            ...(payload.runId ? { runId: payload.runId } : {}),
            startedAt: Date.now(),
          };
        } else if (payload.type === 'run-finished') {
          delete running[payload.threadId];
        }
        return { running };
      });
      for (const handler of agentRunHandlers) handler(payload);
    } else if (msg.type === 'subscription') {
      const payload = msg.payload as SubscriptionEvent;
      if (payload.type === 'new-updates') {
        notifications.show({
          color: 'teal',
          message: `${payload.added ?? 0} 条订阅更新（${payload.unread ?? 0} 条未读）`,
        });
      }
      for (const handler of subscriptionHandlers) handler(payload);
    }
  };
  ws.onopen = () => usePlayerStore.setState({ connected: true });
  ws.onclose = () => {
    usePlayerStore.setState({ connected: false });
    window.clearTimeout(retryTimer);
    retryTimer = window.setTimeout(connectPlayerWs, 1500);
  };
  ws.onerror = () => ws?.close();
}
