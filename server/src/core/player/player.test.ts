import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player } from './player.js';
import type { TrackMeta } from './types.js';

function playerWithTrack(id = 'B'): Player {
  const player = new Player();
  const meta: TrackMeta = {
    platform: 'bilibili',
    id,
    title: `曲 ${id}`,
    artist: '唱见',
    duration: 120,
    source: 'stream',
  };
  player.restoreTrack(meta);
  return player;
}

/** 直接触碰私有状态：模拟 loadfile 已经切到新 entry、旧文件收尾事件延迟送达。 */
function setActiveEntry(player: Player, entryId: number): void {
  (player as unknown as { activeEntryId: number | null }).activeEntryId = entryId;
}

function endFile(player: Player, msg: Record<string, unknown>): void {
  (player as unknown as { onEndFile(message: Record<string, unknown>): void }).onEndFile(msg);
}

test('Player：旧条目延迟送达的 stop 不清空当前曲目', () => {
  const player = playerWithTrack('B');
  setActiveEntry(player, 2);

  endFile(player, { reason: 'stop', playlist_entry_id: 1 });

  assert.equal(player.snapshot().track?.id, 'B');
  assert.equal(player.snapshot().state, 'paused', '仍在播/暂停的当前曲目不应被旧 stop 改成 stopped');
});

test('Player：旧条目延迟送达的 eof 不触发连播推进', () => {
  const player = playerWithTrack('B');
  setActiveEntry(player, 2);
  let ended = 0;
  player.on('ended', () => ended++);

  endFile(player, { reason: 'eof', playlist_entry_id: 1 });

  assert.equal(ended, 0);
  assert.equal(player.snapshot().track?.id, 'B');
});

test('Player：当前条目 eof 保留曲目，由播放服务决定下一首或停止', () => {
  const player = playerWithTrack('B');
  setActiveEntry(player, 2);
  let ended = 0;
  player.on('ended', () => ended++);

  endFile(player, { reason: 'eof', playlist_entry_id: 2 });

  assert.equal(ended, 1);
  assert.equal(player.snapshot().track?.id, 'B', 'eof 后不得自己清空 current，否则连播间隙底栏闪现未在播放');
});
