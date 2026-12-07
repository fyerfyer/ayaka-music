import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneDiskCaches } from './disk-cache.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function tmpDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-disk-cache-'));
}

function writeFile(filePath: string, size: number, mtime: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(size, 1));
  fs.utimesSync(filePath, new Date(mtime), new Date(mtime));
}

test('pruneDiskCaches：音频按 24h 清理、知识库按 expiresAt、MPRIS 按 30 天', async () => {
  const dataDir = tmpDataDir();
  const now = Date.UTC(2026, 0, 1);

  const audioOld = path.join(dataDir, 'cache', 'audio', 'shared', 'bilibili-old', 'source.bin');
  const audioFresh = path.join(dataDir, 'cache', 'audio', 'shared', 'bilibili-new', 'source.bin');
  writeFile(audioOld, 100, now - 25 * HOUR);
  writeFile(audioFresh, 10, now - 1 * HOUR);

  const knowledgeDir = path.join(dataDir, 'cache', 'knowledge');
  const expiredJson = JSON.stringify({ key: 'old', expiresAt: now - 1, value: {} });
  const freshJson = JSON.stringify({ key: 'new', expiresAt: now + DAY, value: {} });
  fs.mkdirSync(knowledgeDir, { recursive: true });
  fs.writeFileSync(path.join(knowledgeDir, 'expired.json'), expiredJson);
  fs.writeFileSync(path.join(knowledgeDir, 'fresh.json'), freshJson);

  const mprisOld = path.join(dataDir, 'cache', 'mpris', 'old.img');
  const mprisFresh = path.join(dataDir, 'cache', 'mpris', 'fresh.img');
  writeFile(mprisOld, 20, now - 31 * DAY);
  writeFile(mprisFresh, 5, now - DAY);

  const result = await pruneDiskCaches({ dataDir, now });

  assert.deepEqual(result.audio, { removedFiles: 1, removedBytes: 100, keptBytes: 10 });
  assert.equal(fs.existsSync(audioOld), false);
  assert.equal(fs.existsSync(audioFresh), true);

  assert.deepEqual(result.knowledge, {
    removedFiles: 1,
    removedBytes: Buffer.byteLength(expiredJson),
    keptBytes: Buffer.byteLength(freshJson),
  });
  assert.equal(fs.existsSync(path.join(knowledgeDir, 'expired.json')), false);
  assert.equal(fs.existsSync(path.join(knowledgeDir, 'fresh.json')), true);

  assert.deepEqual(result.mpris, { removedFiles: 1, removedBytes: 20, keptBytes: 5 });
  assert.equal(fs.existsSync(mprisOld), false);
  assert.equal(fs.existsSync(mprisFresh), true);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('pruneDiskCaches：音频/MPRIS 总大小按 mtime LRU 压到上限', async () => {
  const dataDir = tmpDataDir();
  const now = Date.UTC(2026, 0, 1);
  const audioRoot = path.join(dataDir, 'cache', 'audio', 'shared');
  const oldest = path.join(audioRoot, 'a', 'source.bin');
  const newer = path.join(audioRoot, 'b', 'source.bin');
  writeFile(oldest, 10, now - 2 * HOUR);
  writeFile(newer, 10, now - HOUR);

  const mprisDir = path.join(dataDir, 'cache', 'mpris');
  const mprisOldest = path.join(mprisDir, 'a.img');
  const mprisNewer = path.join(mprisDir, 'b.img');
  writeFile(mprisOldest, 10, now - 2 * DAY);
  writeFile(mprisNewer, 10, now - DAY);

  const result = await pruneDiskCaches({
    dataDir,
    now,
    audioMaxBytes: 10,
    mprisMaxBytes: 10,
  });

  assert.equal(result.audio.removedFiles, 1);
  assert.equal(result.audio.removedBytes, 10);
  assert.equal(result.audio.keptBytes, 10);
  assert.equal(fs.existsSync(oldest), false);
  assert.equal(fs.existsSync(newer), true);

  assert.equal(result.mpris.removedFiles, 1);
  assert.equal(result.mpris.keptBytes, 10);
  assert.equal(fs.existsSync(mprisOldest), false);
  assert.equal(fs.existsSync(mprisNewer), true);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('pruneDiskCaches：对齐 stems/segments、本地封面引用与 mastra 遗留文件', async () => {
  const dataDir = tmpDataDir();
  const now = Date.UTC(2026, 0, 1);
  const stemsDir = path.join(dataDir, 'cache', 'lyrics-align', 'stems');
  const segmentsDir = path.join(dataDir, 'cache', 'lyrics-align', 'segments');

  const stemOld = path.join(stemsDir, 'old', 'vocals.wav');
  const stemFresh = path.join(stemsDir, 'new', 'vocals.wav');
  writeFile(stemOld, 30, now - 8 * DAY);
  writeFile(stemFresh, 40, now - DAY);

  const segmentOld = path.join(segmentsDir, 'old.json');
  const segmentFresh = path.join(segmentsDir, 'new.json');
  writeFile(segmentOld, 11, now - 31 * DAY);
  writeFile(segmentFresh, 12, now - DAY);

  const coversDir = path.join(dataDir, 'cache', 'local-covers');
  const coverByPath = path.join(coversDir, 'track-a.jpg');
  const coverByName = path.join(coversDir, 'track-b.jpg');
  const coverOrphan = path.join(coversDir, 'orphan.jpg');
  writeFile(coverByPath, 3, now - DAY);
  writeFile(coverByName, 4, now - DAY);
  writeFile(coverOrphan, 5, now - DAY);

  const legacy = path.join(dataDir, 'mastra.libsql');
  writeFile(legacy, 6, now - DAY);

  const result = await pruneDiskCaches({
    dataDir,
    now,
    referencedLocalCovers: new Set([coverByPath, 'track-b']),
  });

  assert.deepEqual(result.alignStems, { removedFiles: 1, removedBytes: 30, keptBytes: 40 });
  assert.equal(fs.existsSync(stemOld), false);
  assert.equal(fs.existsSync(stemFresh), true);

  assert.deepEqual(result.alignSegments, { removedFiles: 1, removedBytes: 11, keptBytes: 12 });
  assert.equal(fs.existsSync(segmentOld), false);
  assert.equal(fs.existsSync(segmentFresh), true);

  assert.deepEqual(result.localCovers, { removedFiles: 1, removedBytes: 5, keptBytes: 7 });
  assert.equal(fs.existsSync(coverByPath), true);
  assert.equal(fs.existsSync(coverByName), true);
  assert.equal(fs.existsSync(coverOrphan), false);

  assert.deepEqual(result.legacy, { removedFiles: 1, removedBytes: 6, keptBytes: 0 });
  assert.equal(fs.existsSync(legacy), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});
