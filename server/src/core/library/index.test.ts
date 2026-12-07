import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { openStore, type DB } from '../store.js';
import { Library } from './index.js';

function tmpDb(): { db: DB; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-test-'));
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

test('migration：建表且 user_version 递增，重复 open 不重复迁移', () => {
  const { db, dir } = tmpDb();
  assert.equal(db.pragma('user_version', { simple: true }), 29);
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
    (r) => r.name,
  );
  for (const t of ['tracks', 'playlists', 'playlist_items', 'downloads', 'history', 'lyrics', 'lyric_alignments', 'local_files']) {
    assert.ok(tables.includes(t), `缺少表 ${t}`);
  }
  assert.ok(!tables.includes('settings'), 'v8 应删除旧 settings 表');
  db.close();
  const db2 = openStore(path.join(dir, 'test.db'));
  assert.equal(db2.pragma('user_version', { simple: true }), 29);
  db2.close();
});

test('tracks：upsert 幂等且覆盖更新', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item('BV1'));
  lib.upsertTrack(item('BV1', { bvid: 'BV1', cid: 123 }));
  const got = lib.getTrack('bilibili', 'BV1')!;
  assert.equal(got.title, '测试曲 BV1');
  assert.deepEqual(got.extra, { bvid: 'BV1', cid: 123 });
  assert.equal(lib.searchTracks('唱见X').length, 1);
  assert.equal(lib.searchTracks('不存在').length, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tracks：精简条目 upsert 不得抹掉已有 cover/album/extra', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item('BV1', { bvid: 'BV1', cid: 123 }));
  lib.upsertTrack({ platform: 'bilibili', id: 'BV1', title: '测试曲 BV1', artist: '唱见X' });
  const got = lib.getTrack('bilibili', 'BV1')!;
  assert.equal(got.cover, 'https://example.com/BV1.jpg');
  assert.equal(got.album, 'BV1xx');
  assert.equal(got.duration, 200);
  assert.deepEqual(got.extra, { bvid: 'BV1', cid: 123 });

  lib.updateTrackCover('bilibili', 'BV1', 'https://example.com/new.jpg');
  assert.equal(lib.getTrack('bilibili', 'BV1')!.cover, 'https://example.com/BV1.jpg', '已有封面不覆盖');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('tracks：批量读取按输入顺序返回、跨分块、缺失为 null', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const items: MusicItem[] = [];
  for (let i = 0; i < 205; i += 1) items.push(item(`BV${i}`, { index: i }));
  lib.upsertTracks(items);

  const keys = [
    { platform: 'bilibili', id: 'BV204' },
    { platform: 'bilibili', id: 'missing' },
    { platform: 'bilibili', id: 'BV0' },
    { platform: 'bilibili', id: 'BV150' },
  ];
  const found = lib.getTracks(keys);
  assert.equal(found.length, keys.length);
  assert.equal(found[0]!.id, 'BV204');
  assert.equal(found[1], null);
  assert.equal(found[2]!.title, '测试曲 BV0');
  assert.equal(found[3]!.cover, 'https://example.com/BV150.jpg');
  assert.deepEqual(found[3]!.extra, { index: 150 });
  assert.deepEqual(lib.getTracks([]), []);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('playlists：CRUD / 增删条目 / 去重 / 排序', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const p = lib.createPlaylist('日语歌');
  assert.equal(p.name, '日语歌');

  assert.equal(lib.addPlaylistItems(p.id, [item('A'), item('B'), item('C')]), 3);
  assert.equal(lib.addPlaylistItems(p.id, [item('A'), item('D')]), 1, 'A 重复应跳过');
  assert.deepEqual(
    lib.getPlaylistItems(p.id).map((t) => t.id),
    ['A', 'B', 'C', 'D'],
  );

  lib.reorderPlaylist(p.id, ['bilibili:D', 'bilibili:C', 'bilibili:B', 'bilibili:A']);
  assert.deepEqual(
    lib.getPlaylistItems(p.id).map((t) => t.id),
    ['D', 'C', 'B', 'A'],
  );

  lib.removePlaylistItem(p.id, 'bilibili', 'B');
  assert.deepEqual(
    lib.getPlaylistItems(p.id).map((t) => t.id),
    ['D', 'C', 'A'],
  );

  const lists = lib.listPlaylists();
  assert.equal(lists[0]!.item_count, 3);

  lib.deletePlaylist(p.id);
  assert.equal(lib.getPlaylist(p.id), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('playlists：批量移除忽略未知/重复键并返回实际删除数', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const p = lib.createPlaylist('批量移除');
  lib.addPlaylistItems(p.id, [item('A'), item('B'), item('C'), item('D')]);

  const removed = lib.removePlaylistItems(p.id, [
    { platform: 'bilibili', id: 'A' },
    { platform: 'bilibili', id: 'A' },
    { platform: 'bilibili', id: 'missing' },
    { platform: 'netease-music', id: 'B' },
    { platform: 'bilibili', id: 'C' },
  ]);
  assert.equal(removed, 2);
  assert.deepEqual(
    lib.getPlaylistItems(p.id).map((t) => t.id),
    ['B', 'D'],
  );
  assert.equal(lib.listPlaylists()[0]!.item_count, 2);
  assert.equal(lib.removePlaylistItems(p.id, [{ platform: 'bilibili', id: 'nope' }]), 0);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('history：写入后按时间倒序读取', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);

  lib.addHistory('bilibili', 'BV1');
  const recent = lib.recentHistory(10);
  assert.equal(recent.length, 1);
  assert.equal(recent[0]!.track_id, 'BV1');
  lib.clearHistory();
  assert.equal(lib.recentHistory(10).length, 0);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('downloads：按曲目去重、过滤失效文件，支持 q/artist/sort', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const fileA = path.join(dir, 'a.mp3');
  const fileB = path.join(dir, 'b.mp3');
  fs.writeFileSync(fileA, 'a');
  fs.writeFileSync(fileB, 'b');
  lib.upsertTrack(item('A'));
  lib.upsertTrack({ ...item('B'), title: '另一首', artist: '别人' });

  const insert = db.prepare(
    `INSERT INTO downloads (id, platform, track_id, quality, status, path, error, progress, created_at, updated_at)
     VALUES (@id, 'bilibili', @trackId, 'standard', 'done', @filePath, NULL, 1, @created, @created)`,
  );
  insert.run({ id: 'd1', trackId: 'A', filePath: fileA, created: '2026-12-01 00:00:00' });
  insert.run({ id: 'd2', trackId: 'A', filePath: fileA, created: '2026-12-02 00:00:00' });
  insert.run({
    id: 'd3',
    trackId: 'B',
    filePath: path.join(dir, 'missing.mp3'),
    created: '2026-12-03 00:00:00',
  });

  const all = lib.listDownloadedTracks();
  assert.equal(all.total, 1, '重复 done 行和失效文件都要过滤');
  assert.equal(all.items[0]!.item.id, 'A');
  assert.equal(all.items[0]!.item.playable, true);
  assert.equal(all.items[0]!.downloadedAt, '2026-12-02 00:00:00');

  assert.equal(lib.listDownloadedTracks({ q: '测试曲' }).total, 1);
  assert.equal(lib.listDownloadedTracks({ q: '不存在' }).total, 0);
  assert.equal(lib.listDownloadedTracks({ artist: '唱见X' }).total, 1);
  assert.equal(lib.listDownloadedTracks({ artist: '别人' }).total, 0);
  assert.equal(lib.listAllDownloadedItems().length, 1);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('local：listLocalTracks 返回 addedAt，lyrics_path 也算有歌词', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const audio = path.join(dir, 'local.mp3');
  fs.writeFileSync(audio, 'x');
  lib.upsertTrack({ platform: 'local', id: 'L1', title: '本地曲', artist: 'Alpha', duration: 180 });
  lib.upsertLocalFile({
    id: 'lf1',
    path: audio,
    trackId: 'L1',
    size: 1,
    mtimeMs: 1,
    lyricsPath: path.join(dir, 'local.lrc'),
  });
  const result = lib.listLocalTracks({ q: '本地曲' });
  assert.equal(result.total, 1);
  assert.equal(result.items[0]!.hasLyrics, true);
  assert.ok(result.items[0]!.addedAt);
  assert.equal(result.items[0]!.item.platform, 'local');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('lyrics_match_cache：plan 保存/覆盖、metadata hash 随行更新', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.saveLyricsMatchPlan({
    platform: 'bilibili',
    id: 'BV1',
    metadataHash: 'hash-1',
    planJson: '{"titles":["a"]}',
  });
  assert.equal(lib.getLyricsMatch('bilibili', 'BV1')!.metadata_hash, 'hash-1');
  assert.equal(lib.getLyricsMatch('bilibili', 'BV1')!.plan_json, '{"titles":["a"]}');

  lib.saveLyricsMatchPlan({
    platform: 'bilibili',
    id: 'BV1',
    metadataHash: 'hash-2',
    planJson: '{"titles":["b"]}',
  });
  assert.equal(lib.getLyricsMatch('bilibili', 'BV1')!.metadata_hash, 'hash-2');
  assert.equal(lib.getLyricsMatch('bilibili', 'BV1')!.plan_json, '{"titles":["b"]}');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('feedback / interactions：点赞踩当前状态与事件写入', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertFeedback('bilibili', 'BV1', 1);
  assert.equal(lib.getFeedback('bilibili', 'BV1')!.sentiment, 1);
  assert.equal(lib.listFeedback()[0]!.track_id, 'BV1');
  lib.upsertFeedback('bilibili', 'BV1', -1);
  assert.equal(lib.getFeedback('bilibili', 'BV1')!.sentiment, -1);
  lib.recordInteraction({
    platform: 'bilibili',
    trackId: 'BV1',
    event: 'play',
    context: { source: 'test' },
  });
  assert.equal(lib.listInteractions()[0]!.event, 'play');
  assert.equal(lib.deleteFeedback('bilibili', 'BV1'), true);
  assert.equal(lib.getFeedback('bilibili', 'BV1'), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('downloads：状态流转与本地路径查询', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  lib.upsertTrack(item('BV9'));
  lib.insertDownload({
    id: 'task-1',
    platform: 'bilibili',
    track_id: 'BV9',
    quality: 'high',
    status: 'pending',
    path: null,
    error: null,
    progress: 0,
  });
  lib.updateDownload('task-1', { status: 'downloading', progress: 0.5 });
  const fake = path.join(dir, 'fake.mp3');
  fs.writeFileSync(fake, 'x');
  lib.updateDownload('task-1', { status: 'done', path: fake, progress: 1 });
  assert.equal(lib.findLocalPath('bilibili', 'BV9'), fake);
  assert.equal(lib.findLocalPath('bilibili', 'nope'), null);
  assert.equal(lib.listDownloads()[0]!.status, 'done');
  assert.equal(lib.findDownloadByTrack('bilibili', 'BV9', ['done'])?.id, 'task-1');
  assert.equal(lib.findDownloadByTrack('bilibili', 'BV9', ['pending']), null);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('local library：path 去重、缺失标记与歌词状态', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);
  const local = { platform: 'local', id: 'local-1', title: '本地曲', artist: '歌手', type: 'music' as const, playable: true };
  const localPath = path.join(dir, 'local-1.mp3');
  fs.writeFileSync(localPath, 'x');
  lib.upsertTrack(local);
  lib.upsertLocalFile({
    id: 'local-1', path: localPath, trackId: 'local-1', size: 10, mtimeMs: 20,
  });
  assert.equal(lib.findLocalPath('local', 'local-1'), localPath);
  assert.equal(lib.listLocalTracks({}).total, 1);
  assert.equal(lib.listLocalTracks({ q: '本地' }).items[0]!.item.title, '本地曲');
  lib.upsertLyric({
    platform: 'local', id: 'local-1', lrc: '[00:01.00]hello', tlyric: null, romalrc: null,
    source: 'sidecar', synced: 1, matchVersion: 3,
  });
  assert.equal(lib.listLocalTracks({}).items[0]!.hasLyrics, true);
  lib.markLocalFilesMissingExcept([]);
  assert.equal(lib.listLocalTracks({}).total, 0);
  assert.equal(lib.listLocalTracks({ includeMissing: true }).items[0]!.missing, true);
  assert.equal(lib.getTrack('local', 'local-1')!.playable, false);
  lib.upsertLocalFile({
    id: 'local-1', path: localPath, trackId: 'local-1', size: 10, mtimeMs: 20,
  });
  assert.equal(lib.findLocalPath('local', 'local-1'), localPath);

  // 艺术家聚合：同一艺术家多首、不同专辑，筛选与计数都正确
  const local2 = {
    platform: 'local', id: 'local-2', title: '本地曲二', artist: '歌手',
    album: '专辑二', cover: 'https://example.com/local-2.jpg', duration: 120,
    type: 'music' as const, playable: true,
  };
  const local2Path = path.join(dir, 'local-2.mp3');
  fs.writeFileSync(local2Path, 'x');
  lib.upsertTrack(local2);
  lib.upsertLocalFile({
    id: 'local-2', path: local2Path, trackId: 'local-2', size: 10, mtimeMs: 20,
  });
  const artists = lib.listLibraryArtists();
  assert.equal(artists.total, 1);
  assert.equal(artists.items[0]!.artist, '歌手');
  assert.equal(artists.items[0]!.trackCount, 2);
  assert.equal(artists.items[0]!.albumCount, 1);
  assert.equal(artists.items[0]!.duration, 120);
  assert.equal(lib.listLocalTracks({ artist: '歌手' }).total, 2);
  assert.equal(lib.listLocalTracks({ artist: '不存在' }).total, 0);

  // 已下载曲目也进入艺术家聚合，和本地曲目按 artist 合并
  const downloaded = {
    platform: 'bilibili', id: 'BV-downloaded', title: '下载曲',
    artist: '歌手', album: '下载专辑', duration: 180, type: 'music' as const,
  };
  lib.upsertTrack(downloaded);
  lib.insertDownload({
    id: 'download-1', platform: 'bilibili', track_id: 'BV-downloaded',
    quality: 'high', status: 'done', path: path.join(dir, 'downloaded.mp3'),
    error: null, progress: 1,
  });
  const merged = lib.listLibraryArtists();
  assert.equal(merged.total, 1);
  assert.equal(merged.items[0]!.trackCount, 3);
  assert.equal(merged.items[0]!.albumCount, 2);
  assert.equal(merged.items[0]!.duration, 300);
  assert.deepEqual(
    new Set(lib.listLibraryTracksByArtist('歌手').map((track) => track.id)),
    new Set(['local-1', 'local-2', 'BV-downloaded']),
  );
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('播放全部列表：本地/已下载全量、去重且只保留磁盘上存在的文件', () => {
  const { db, dir } = tmpDb();
  const lib = new Library(db);

  const localRows = [
    { id: 'local-a', title: '旧曲', createdAt: '2026-01-01 00:00:00' },
    { id: 'local-b', title: '新曲', createdAt: '2026-01-03 00:00:00' },
    { id: 'local-c', title: '中曲', createdAt: '2026-01-02 00:00:00' },
    { id: 'local-missing', title: '缺失曲', createdAt: '2026-01-04 00:00:00' },
  ];
  for (const row of localRows) {
    const filePath = path.join(dir, `${row.id}.mp3`);
    fs.writeFileSync(filePath, 'x');
    lib.upsertTrack({
      platform: 'local',
      id: row.id,
      title: row.title,
      artist: '歌手',
      type: 'music',
      playable: true,
    });
    lib.upsertLocalFile({
      id: row.id,
      path: filePath,
      trackId: row.id,
      size: 1,
      mtimeMs: 1,
    });
    db.prepare('UPDATE local_files SET created_at = ? WHERE id = ?').run(row.createdAt, row.id);
  }
  lib.markLocalFilesMissingExcept(['local-a', 'local-b', 'local-c']);
  assert.deepEqual(
    lib.listAllLocalItems().map((track) => track.id),
    ['local-b', 'local-c', 'local-a'],
  );

  const downloadedPath = path.join(dir, 'downloaded.mp3');
  const oldPath = path.join(dir, 'downloaded-old.mp3');
  fs.writeFileSync(downloadedPath, 'x');
  fs.writeFileSync(oldPath, 'x');
  for (const [id, title] of [
    ['BV-done', '下载曲'],
    ['BV-stale', '失效文件'],
    ['BV-pending', '未完成任务'],
  ] as const) {
    lib.upsertTrack({ platform: 'bilibili', id, title, artist: '歌手', type: 'music' });
  }
  lib.insertDownload({
    id: 'dl-old', platform: 'bilibili', track_id: 'BV-done', quality: 'high',
    status: 'done', path: oldPath, error: null, progress: 1,
  });
  lib.insertDownload({
    id: 'dl-new', platform: 'bilibili', track_id: 'BV-done', quality: 'high',
    status: 'done', path: downloadedPath, error: null, progress: 1,
  });
  lib.insertDownload({
    id: 'dl-stale', platform: 'bilibili', track_id: 'BV-stale', quality: 'high',
    status: 'done', path: path.join(dir, 'deleted.mp3'), error: null, progress: 1,
  });
  lib.insertDownload({
    id: 'dl-pending', platform: 'bilibili', track_id: 'BV-pending', quality: 'high',
    status: 'pending', path: null, error: null, progress: 0,
  });
  db.prepare('UPDATE downloads SET created_at = ? WHERE id = ?').run(
    '2026-01-02 00:00:00',
    'dl-new',
  );
  db.prepare('UPDATE downloads SET created_at = ? WHERE id = ?').run(
    '2026-01-01 00:00:00',
    'dl-old',
  );
  const downloaded = lib.listAllDownloadedItems();
  assert.deepEqual(
    downloaded.map((track) => track.id),
    ['BV-done'],
  );
  assert.equal(downloaded[0]!.title, '下载曲');

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
