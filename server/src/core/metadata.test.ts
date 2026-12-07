import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore } from './store.js';
import { Library } from './library/index.js';
import { TrackMetadataService } from './metadata.js';

function tmp(): { db: ReturnType<typeof openStore>; dir: string; lib: Library } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-meta-'));
  const db = openStore(path.join(dir, 't.db'));
  return { db, dir, lib: new Library(db) };
}

const item: MusicItem = {
  platform: 'netease-music',
  id: '1',
  title: '原标题',
  artist: '原艺术家',
  duration: 200,
};

test('TrackMetadataService：详情 title 为 null 时不覆盖已有标题，只补封面', async () => {
  const { db, dir, lib } = tmp();
  lib.upsertTrack(item);
  const service = new TrackMetadataService(
    lib,
    {
      getTrackDetail: async () => ({
        platform: 'netease-music',
        id: '1',
        // 网易云详情对部分条目返回 null title（实测 1415234617）
        title: null as unknown as string,
        artist: '',
        cover: 'https://example.com/cover.jpg',
        duration: 259,
      }),
    },
    () => true,
  );
  const updated = await service.enrich(item);
  assert.equal(updated?.cover, 'https://example.com/cover.jpg');
  const stored = lib.getTrack('netease-music', '1')!;
  assert.equal(stored.title, '原标题');
  assert.equal(stored.artist, '原艺术家');
  assert.equal(stored.cover, 'https://example.com/cover.jpg');
  assert.equal(stored.duration, 200, '已有 duration 不被详情覆盖');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('TrackMetadataService：已有封面/未启用不请求', async () => {
  const { db, dir, lib } = tmp();
  lib.upsertTrack(item);
  let calls = 0;
  const manager = { getTrackDetail: async () => { calls++; return null; } };
  const disabled = new TrackMetadataService(lib, manager, () => false);
  assert.equal(await disabled.enrich(item), null);
  const withCover = new TrackMetadataService(lib, manager, () => true);
  assert.equal(await withCover.enrich({ ...item, cover: 'x' }), null);
  assert.equal(calls, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
