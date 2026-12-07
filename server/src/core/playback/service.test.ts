import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore, type DB } from '../store.js';
import { Library } from '../library/index.js';
import { PlaybackService, PlaybackStateStore } from './index.js';
import type { Player, PlayerStateName, TrackMeta } from '../player/index.js';
import type { PluginManager } from '../plugin-host/index.js';

function tmpDb(): { db: DB; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-playback-'));
  const db = openStore(path.join(dir, 'test.db'));
  return { db, dir };
}

function item(id: string, extra?: Record<string, unknown>): MusicItem {
  return {
    platform: 'bilibili',
    id,
    title: `测试曲 ${id}`,
    artist: '唱见X',
    album: 'BV1xx',
    cover: `https://example.com/${id}.jpg`,
    duration: 200,
    extra,
  };
}

class FakePlayer extends EventEmitter {
  state: PlayerStateName = 'idle';
  current: TrackMeta | null = null;
  position = 0;
  duration: number | null = null;
  volume = 100;
  error: string | null = null;
  restored = false;
  /** 模拟源解析/loadfile 失败，用于验证自动连播失败路径。 */
  failLoads = false;
  /** loadResolved 实际应用到的曲目 id（concurrency 测试断言旧操作被丢弃）。 */
  readonly loads: string[] = [];
  private previous: {
    current: TrackMeta | null;
    state: PlayerStateName;
    position: number;
    duration: number | null;
    restored: boolean;
  } | null = null;

  beginTrack(meta: TrackMeta): void {
    this.previous = {
      current: this.current,
      state: this.state,
      position: this.position,
      duration: this.duration,
      restored: this.restored,
    };
    this.current = { ...meta };
    this.state = 'loading';
    this.restored = false;
    this.position = 0;
    this.duration = meta.duration ?? null;
  }

  async loadResolved(): Promise<void> {
    if (this.failLoads) throw new Error('load failed');
    this.previous = null;
    this.state = 'playing';
    if (this.current) this.loads.push(this.current.id);
  }

  async resume(): Promise<void> {
    if (this.state === 'paused') this.state = 'playing';
  }

  async pause(): Promise<void> {
    if (this.state === 'playing') this.state = 'paused';
  }

  async togglePause(): Promise<void> {
    if (this.state === 'playing') this.state = 'paused';
    else if (this.state === 'paused') this.state = 'playing';
  }

  async seek(position: number): Promise<void> {
    this.position = position;
  }

  async setVolume(volume: number): Promise<void> {
    this.volume = volume;
  }

  async stop(): Promise<void> {
    this.previous = null;
    this.current = null;
    this.position = 0;
    this.duration = null;
    this.state = 'stopped';
    this.restored = false;
  }

  snapshot() {
    return {
      state: this.state,
      track: this.current,
      position: this.position,
      duration: this.duration,
      volume: this.volume,
      error: this.error,
    };
  }

  getCurrentTrack(): TrackMeta | null {
    return this.current;
  }

  abortTrack(): void {
    const prev = this.previous;
    this.previous = null;
    if (!prev || !prev.current || prev.state === 'loading') {
      this.state = 'idle';
      this.current = null;
      this.position = 0;
      this.duration = null;
      this.restored = false;
      return;
    }
    this.current = prev.current;
    this.position = prev.position;
    this.duration = prev.duration;
    this.state = prev.state;
    this.restored = prev.restored;
  }

  restoreTrack(meta: TrackMeta): void {
    this.current = { ...meta };
    this.state = 'paused';
    this.restored = true;
    this.position = 0;
    this.duration = meta.duration ?? null;
  }

  isRestored(): boolean {
    return this.restored;
  }

  getMpvVersion(): [number, number] {
    return [0, 34];
  }

  getStderrTail(): string {
    return '';
  }
}

function makeService(db: DB, player: FakePlayer, stateStore?: PlaybackStateStore): PlaybackService {
  const library = new Library(db);
  library.findLocalPath = () => '/tmp/ayaka-fake.mp3';
  return new PlaybackService(
    player as unknown as Player,
    {} as PluginManager,
    library,
    undefined,
    stateStore,
  );
}

/** 源解析受 gate 控制的联网播放服务：用于双击/EOF+手动切歌的并发测试。 */
function makeNetworkService(
  db: DB,
  player: FakePlayer,
  gates: Map<string, Promise<void>>,
): PlaybackService {
  const library = new Library(db);
  library.findLocalPath = () => null;
  const manager = {
    getMediaSource: async (value: MusicItem) => {
      const gate = gates.get(value.id);
      if (gate) await gate;
      return { url: `https://example.com/${value.id}.m4a` };
    },
  };
  return new PlaybackService(
    player as unknown as Player,
    manager as unknown as PluginManager,
    library,
  );
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function waitForQueueUpdate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** 轮询等待异步连播链路（advanceNext 内有多个 await）到达期望状态。 */
async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor 超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('PlaybackService：单曲循环下手动 next 前进并回卷，模式不变', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const service = makeService(db, player);
  const items = [item('A'), item('B'), item('C')];

  await service.playCollection(items, 0);
  service.setMode('repeat-one');
  assert.equal(player.snapshot().track?.id, 'A');
  assert.equal(service.queueSnapshot().mode, 'repeat-one');

  await service.next();
  assert.equal(player.snapshot().track?.id, 'B');
  assert.equal(service.queueSnapshot().mode, 'repeat-one', '手动切歌不改变模式');

  await service.next();
  await service.next();
  assert.equal(player.snapshot().track?.id, 'A', '队末回卷到第一首');
  assert.equal(service.queueSnapshot().mode, 'repeat-one');

  await service.prev();
  assert.equal(player.snapshot().track?.id, 'C', '手动上一首队首回卷到队尾');
  assert.equal(service.queueSnapshot().mode, 'repeat-one');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：自然播完在单曲循环下重播当前，不误判为手动切歌', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const service = makeService(db, player);
  await service.playCollection([item('A'), item('B')], 0);
  service.setMode('repeat-one');

  player.emit('ended');
  await waitForQueueUpdate();
  assert.equal(player.snapshot().track?.id, 'A');
  assert.equal(service.queueSnapshot().mode, 'repeat-one');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：自然播完重播失败不会卡在假播放，连续失败后停止', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const service = makeService(db, player);
  await service.playCollection([item('A')], 0);
  service.setMode('repeat-one');

  // 单曲循环自然播完重播时重新解析失败：abortTrack 会把"上一现场"恢复成
  // playing，但它其实是已经播完的曲目，不能据此认为还在播并停在结尾。
  player.failLoads = true;
  player.emit('ended');
  await waitFor(() => player.state === 'stopped');

  assert.equal(player.snapshot().track, null);
  assert.equal(player.snapshot().state, 'stopped');
  assert.equal(service.queueSnapshot().currentUid, service.queueSnapshot().entries[0]!.uid);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：队列/模式/当前曲目/音量持久化，重启恢复为暂停', async () => {
  const { db, dir } = tmpDb();
  const file = path.join(dir, 'test.db');
  const player = new FakePlayer();
  const store = new PlaybackStateStore(db);
  const service = makeService(db, player, store);

  await service.playCollection([item('A'), item('B'), item('C')], 1);
  service.setMode('shuffle');
  await service.setVolume(42);
  service.flush();
  db.close();

  const reopened = openStore(file);
  const player2 = new FakePlayer();
  const service2 = makeService(reopened, player2, new PlaybackStateStore(reopened));
  await service2.restore();

  const queue = service2.queueSnapshot();
  assert.deepEqual(
    queue.entries.map((entry) => entry.id),
    ['A', 'B', 'C'],
  );
  assert.equal(queue.mode, 'shuffle');
  assert.equal(queue.currentUid, queue.entries[1]!.uid, '恢复到上次当前曲目');
  assert.equal(player2.snapshot().state, 'paused');
  assert.equal(player2.snapshot().track?.id, 'B');
  assert.equal(player2.isRestored(), true);
  assert.equal(player2.volume, 42);

  await service2.togglePause();
  assert.equal(player2.snapshot().state, 'playing');
  assert.equal(player2.snapshot().track?.id, 'B');
  assert.equal(player2.isRestored(), false);

  reopened.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：恢复时当前曲目索引缺失则保留队列、清空游标', async () => {
  const { db, dir } = tmpDb();
  const store = new PlaybackStateStore(db);
  store.saveQueue({
    entries: [
      { uid: 'u1', platform: 'local', id: 'missing-a' },
      { uid: 'u2', platform: 'local', id: 'missing-b' },
    ],
    cursor: 0,
    mode: 'repeat-all',
    playedInRound: [],
    shuffleHistory: [],
  });
  store.savePlayer({ currentPlatform: 'local', currentId: 'missing-a', volume: 80 });

  const player = new FakePlayer();
  const service = makeService(db, player, store);
  await service.restore();
  assert.equal(service.queueSnapshot().entries.length, 2, '队列条目保留');
  assert.equal(service.queueSnapshot().currentUid, null, '缺失当前曲目时清空游标');
  assert.equal(player.snapshot().track, null);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('queueSnapshot：批量取曲目后仍返回完整元数据', () => {
  const { db, dir } = tmpDb();
  const library = new Library(db);
  const player = new EventEmitter() as unknown as Player;
  const service = new PlaybackService(player, {} as PluginManager, library);

  const items = [item('A', { bvid: 'A' }), item('B', { bvid: 'B' }), item('C', { bvid: 'C' })];
  service.addToQueue(items);

  const snapshot = service.queueSnapshot();
  assert.equal(snapshot.entries.length, 3);
  assert.equal(snapshot.currentUid, null);
  snapshot.entries.forEach((entry, i) => {
    assert.equal(entry.platform, 'bilibili');
    assert.equal(entry.id, items[i]!.id);
    assert.equal(entry.track!.title, items[i]!.title);
    assert.equal(entry.track!.artist, '唱见X');
    assert.equal(entry.track!.album, 'BV1xx');
    assert.equal(entry.track!.cover, `https://example.com/${items[i]!.id}.jpg`);
    assert.equal(entry.track!.duration, 200);
    assert.deepEqual(entry.track!.extra, { bvid: items[i]!.id });
  });

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：双击点播时旧请求在 loadResolved 前丢弃，不覆盖新曲目', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const gateA = deferred();
  const gates = new Map<string, Promise<void>>([['A', gateA.promise]]);
  const service = makeNetworkService(db, player, gates);

  const first = service.playItem(item('A'));
  await waitFor(() => player.current?.id === 'A' && player.state === 'loading');
  const second = service.playItem(item('B'));
  await second;
  assert.equal(player.current?.id, 'B');

  gateA.resolve();
  await first;
  assert.deepEqual(player.loads, ['B'], '旧请求不得再 loadResolved');
  assert.equal(player.current?.id, 'B');
  assert.equal(service.queueSnapshot().entries[service.queueSnapshot().entries.length - 1]?.id, 'B');
  const current = service.queueSnapshot().currentUid;
  assert.equal(
    service.queueSnapshot().entries.find((entry) => entry.uid === current)?.id,
    'B',
  );

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：EOF 自动推进中手动切歌，旧推进丢弃且不误报失败', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const gateB = deferred();
  const gates = new Map<string, Promise<void>>([['B', gateB.promise]]);
  const service = makeNetworkService(db, player, gates);

  await service.playCollection([item('A'), item('B'), item('C')], 0);
  assert.deepEqual(player.loads, ['A']);
  player.emit('ended');
  await waitFor(() => player.current?.id === 'B' && player.state === 'loading');

  await service.next();
  assert.equal(player.current?.id, 'C');
  assert.deepEqual(player.loads, ['A', 'C'], '被取代的 EOF 推进不得加载 B');

  gateB.resolve();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(player.current?.id, 'C');
  assert.deepEqual(player.loads, ['A', 'C']);
  const queue = service.queueSnapshot();
  assert.equal(queue.entries.find((entry) => entry.uid === queue.currentUid)?.id, 'C');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('PlaybackService：playCollection 解析中 playItem，旧 collection 不得回滚队列', async () => {
  const { db, dir } = tmpDb();
  const player = new FakePlayer();
  const gateB = deferred();
  const gates = new Map<string, Promise<void>>([['B', gateB.promise]]);
  const service = makeNetworkService(db, player, gates);

  const collection = service.playCollection([item('A'), item('B')], 1);
  await waitFor(() => player.current?.id === 'B' && player.state === 'loading');
  await service.playItem(item('C'));
  assert.equal(player.current?.id, 'C');

  gateB.resolve();
  await collection;
  assert.deepEqual(player.loads, ['C']);
  const queue = service.queueSnapshot();
  assert.equal(queue.entries.find((entry) => entry.uid === queue.currentUid)?.id, 'C');
  assert.ok(queue.entries.some((entry) => entry.id === 'C'));

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
