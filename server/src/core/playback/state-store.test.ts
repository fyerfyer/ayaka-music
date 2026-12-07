import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from '../store.js';
import type { PlayQueueState } from '../queue.js';
import { PlaybackStateStore, normalizePlayMode } from './state-store.js';

function tmpDbPath(): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-playback-state-'));
  return { dir, file: path.join(dir, 'test.db') };
}

function queueState(): PlayQueueState {
  return {
    entries: [
      { uid: 'u1', platform: 'bilibili', id: 'BV1' },
      { uid: 'u2', platform: 'netease-music', id: '123' },
      { uid: 'u3', platform: 'local', id: 'abc' },
    ],
    cursor: 1,
    mode: 'shuffle',
    playedInRound: ['u1', 'u2'],
    shuffleHistory: ['u1'],
  };
}

test('PlaybackStateStore：队列/模式/随机状态/当前曲目/音量跨连接恢复', () => {
  const { dir, file } = tmpDbPath();
  try {
    const db = openStore(file);
    const store = new PlaybackStateStore(db);
    store.saveQueue(queueState());
    store.savePlayer({ currentPlatform: 'netease-music', currentId: '123', volume: 66 });
    db.close();

    const reopened = openStore(file);
    const loaded = new PlaybackStateStore(reopened).load();
    assert.ok(loaded);
    assert.deepEqual(loaded.queue, queueState());
    assert.deepEqual(loaded.current, { platform: 'netease-music', id: '123' });
    assert.equal(loaded.volume, 66);
    reopened.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PlaybackStateStore：非法 JSON/旧 sequential 模式/越界游标安全降级', () => {
  const { dir, file } = tmpDbPath();
  try {
    const db = openStore(file);
    const store = new PlaybackStateStore(db);
    store.saveQueue({
      ...queueState(),
      cursor: 99,
      playedInRound: ['u1', 'u2'],
      shuffleHistory: ['u1'],
    });
    db.prepare("UPDATE player_state SET queue_json = 'not-json', played_json = 'bad', shuffle_history_json = 'bad', mode = 'sequential' WHERE id = 1").run();
    const loaded = store.load();
    assert.ok(loaded);
    assert.deepEqual(loaded.queue?.entries, []);
    assert.equal(loaded.queue?.cursor, -1);
    assert.equal(loaded.queue?.mode, 'repeat-all', '旧 sequential 回落到列表循环');
    assert.deepEqual(loaded.queue?.playedInRound, []);
    assert.deepEqual(loaded.queue?.shuffleHistory, []);

    // 合法队列但游标越界：收敛到最后一个条目
    store.saveQueue({ ...queueState(), cursor: 99 });
    assert.equal(store.load()?.queue?.cursor, 2);

    // 音量钳制
    store.savePlayer({ currentPlatform: null, currentId: null, volume: 999 });
    assert.equal(store.load()?.volume, 150);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PlaybackStateStore：clear 后无状态；normalizePlayMode 只接受三种循环模式', () => {
  const { dir, file } = tmpDbPath();
  try {
    const db = openStore(file);
    const store = new PlaybackStateStore(db);
    store.saveQueue(queueState());
    store.savePlayer({ currentPlatform: 'local', currentId: 'abc', volume: 100 });
    assert.ok(store.load());
    store.clear();
    assert.equal(store.load(), null);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.equal(normalizePlayMode('sequential'), 'repeat-all');
  assert.equal(normalizePlayMode('repeat-one'), 'repeat-one');
  assert.equal(normalizePlayMode('shuffle'), 'shuffle');
  assert.equal(normalizePlayMode('nonsense'), 'repeat-all');
});
