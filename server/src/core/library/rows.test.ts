import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore } from '../store.js';
import { Library } from './index.js';
import { rowToMusicItem } from './rows.js';
import { PlaybackService } from '../playback/service.js';
import type { Player } from '../player/index.js';
import type { PluginManager } from '../plugin-host/index.js';

function item(id: string, extra?: Record<string, unknown>): MusicItem {
  return { platform: 'bilibili', id, title: `曲 ${id}`, artist: '歌手', extra };
}

test('rowToMusicItem：extra JSON 损坏或非对象时降级为 undefined', () => {
  const base = {
    platform: 'p',
    id: 'x',
    title: 't',
    artist: 'a',
    album: null,
    cover: null,
    duration: null,
    type: null,
    playable: null,
    extra: null,
    created_at: '',
    updated_at: '',
  };
  assert.equal(rowToMusicItem(base).extra, undefined);
  assert.deepEqual(rowToMusicItem({ ...base, extra: '{"a":1}' }).extra, { a: 1 });
  assert.equal(rowToMusicItem({ ...base, extra: '{oops' }).extra, undefined);
  assert.equal(rowToMusicItem({ ...base, extra: '[1,2]' }).extra, undefined);
  assert.equal(rowToMusicItem({ ...base, extra: 'null' }).extra, undefined);
});

test('损坏的 tracks.extra 不阻断曲目/歌单/队列读取', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-rows-'));
  const db = openStore(path.join(dir, 'test.db'));
  const library = new Library(db);
  library.upsertTrack(item('A', { bvid: 'A' }));
  library.upsertTrack(item('B', { bvid: 'B' }));
  db.prepare("UPDATE tracks SET extra = '{not-json' WHERE platform = 'bilibili' AND id = 'B'").run();

  assert.deepEqual(library.getTrack('bilibili', 'A')?.extra, { bvid: 'A' });
  const track = library.getTrack('bilibili', 'B');
  assert.equal(track?.title, '曲 B');
  assert.equal(track?.extra, undefined);

  const batch = library.getTracks([
    { platform: 'bilibili', id: 'A' },
    { platform: 'bilibili', id: 'B' },
  ]);
  assert.equal(batch.length, 2);
  assert.equal(batch[1]?.id, 'B');

  const playlist = library.createPlaylist('test');
  library.addPlaylistItems(playlist.id, [item('A'), item('B')]);
  assert.deepEqual(
    library.getPlaylistItems(playlist.id).map((entry) => entry.id),
    ['A', 'B'],
  );

  const player = new EventEmitter() as unknown as Player;
  const service = new PlaybackService(player, {} as PluginManager, library);
  service.addToQueue([item('A'), item('B')]);
  const queue = service.queueSnapshot();
  assert.equal(queue.entries.length, 2);
  assert.equal(queue.entries[1]?.track?.extra, undefined);
  assert.equal(queue.entries[0]?.track?.extra?.bvid, 'A');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
