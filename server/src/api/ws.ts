import type { FastifyInstance } from 'fastify';
import websocketPlugin from '@fastify/websocket';
import { events } from '../core/events.js';
import { getLogger } from '../core/logging.js';
import type { PlaybackService } from '../core/playback/index.js';

const logger = getLogger('ws');

export type WsSocket = {
  readyState: number;
  /** Node ws 的待发送缓冲字节数；部分适配器可能没有该属性。 */
  bufferedAmount?: number;
  send(data: string): void;
  on(event: string, listener: (arg: unknown) => void): void;
  close(): void;
};

const OPEN = 1;
/** 客户端读得慢（后台标签页/断网）时，超过该缓冲量就跳过进度类事件。 */
export const WS_MAX_BUFFERED_BYTES = 1024 * 1024;

function isHighFrequencyProgress(type: string, payload: unknown): boolean {
  if (type === 'player') return true;
  if (type === 'download') {
    const status = (payload as { status?: unknown } | null)?.status;
    return status === 'pending' || status === 'downloading' || status === 'postprocessing';
  }
  return false;
}

/**
 * 单个连接的事件发送器：send 异常不能让事件总线/其他连接中断；
 * 发送缓冲积压时丢弃玩家进度/下载进度（完成/失败事件仍送达）。
 */
export function createSocketSender(socket: WsSocket): (type: string, payload: unknown) => void {
  let closed = false;
  return (type, payload) => {
    if (closed || socket.readyState !== OPEN) return;
    const buffered = socket.bufferedAmount ?? 0;
    if (buffered > WS_MAX_BUFFERED_BYTES && isHighFrequencyProgress(type, payload)) {
      return;
    }
    try {
      socket.send(JSON.stringify({ type, payload }));
    } catch (err) {
      closed = true;
      logger.warn({ err, type }, 'WebSocket 发送失败，关闭连接');
      try {
        socket.close();
      } catch {
        // 连接已经断开；没有可清理的额外状态。
      }
    }
  };
}

/** 一条 WebSocket 通道推送全部事件：player / queue / download / library / lyrics / agent。 */
export async function registerWs(app: FastifyInstance, playback: PlaybackService): Promise<void> {
  await app.register(websocketPlugin);

  app.get('/ws', { websocket: true }, (socket: WsSocket) => {
    const send = createSocketSender(socket);

    // 连接即下发当前播放快照，前端无需先拉 REST
    send('player', playback.snapshot().player);
    send('queue', playback.snapshot().queue);

    const listeners: Array<[string, (payload: unknown) => void]> = (
      [
        'player',
        'queue',
        'download',
        'library',
        'lyrics',
        'lyrics-align',
        'lyrics-batch',
        'local-scan',
        'agent',
        'subscription',
      ] as const
    ).map((type) => {
      const listener = (payload: unknown): void => send(type, payload);
      events.on(type, listener);
      return [type, listener];
    });

    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      for (const [type, listener] of listeners) events.off(type, listener);
    };
    socket.on('close', cleanup);
    socket.on('error', (err: unknown) => {
      logger.warn({ err }, 'WebSocket 连接错误，关闭连接');
      cleanup();
      try {
        socket.close();
      } catch {
        // 对端已断开，close 可能抛错；忽略即可。
      }
    });
  });
}
