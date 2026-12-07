import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WS_MAX_BUFFERED_BYTES, createSocketSender, type WsSocket } from './ws.js';

function fakeSocket(overrides: Partial<WsSocket> = {}): WsSocket & {
  sent: string[];
  closes: number;
} {
  const state = {
    sent: [] as string[],
    closes: 0,
    readyState: 1,
    bufferedAmount: 0,
    send(data: string) {
      state.sent.push(data);
    },
    on() {
      // 单测只覆盖发送器，不需要监听注册。
    },
    close() {
      state.closes += 1;
    },
    ...overrides,
  };
  return state as WsSocket & { sent: string[]; closes: number };
}

test('createSocketSender：正常发送保持 {type,payload} 形状', () => {
  const socket = fakeSocket();
  const send = createSocketSender(socket);
  send('queue', { entries: [] });
  assert.equal(socket.sent.length, 1);
  assert.deepEqual(JSON.parse(socket.sent[0]!), { type: 'queue', payload: { entries: [] } });
});

test('createSocketSender：缓冲积压时跳过播放进度/下载进度，业务事件仍发送', () => {
  const socket = fakeSocket({ bufferedAmount: WS_MAX_BUFFERED_BYTES + 1 });
  const send = createSocketSender(socket);
  send('player', { position: 1 });
  send('download', { id: 'd', status: 'downloading', progress: 0.5 });
  send('download', { id: 'd', status: 'done', progress: 1 });
  send('queue', { entries: [] });
  assert.deepEqual(
    socket.sent.map((line) => JSON.parse(line).type),
    ['download', 'queue'],
  );
});

test('createSocketSender：send 抛错只关闭当前连接，不影响后续调用', () => {
  const socket = fakeSocket();
  socket.send = () => {
    throw new Error('socket closed');
  };
  const send = createSocketSender(socket);
  send('queue', {});
  send('queue', {});
  assert.equal(socket.closes, 1);
});
