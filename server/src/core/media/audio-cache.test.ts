import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import { buildAudioYtDlpArgs, ensureAudioFile } from './audio-cache.js';

const ITEM: MusicItem = {
  platform: 'bilibili',
  id: 'BV1',
  title: '歌',
  artist: '手',
};

const DATA_URL = 'data:audio/mpeg;base64,QUJDRA==';

test('buildAudioYtDlpArgs：源页面放在 -- 之后，拒绝 option 形态的地址', () => {
  const args = buildAudioYtDlpArgs('https://www.bilibili.com/video/BV1', '/tmp/audio');
  assert.equal(args.at(-2), '--');
  assert.equal(args.at(-1), 'https://www.bilibili.com/video/BV1');
  assert.throws(() => buildAudioYtDlpArgs('-x', '/tmp/audio'), /非法/);
  assert.throws(() => buildAudioYtDlpArgs('', '/tmp/audio'), /非法/);
});

test('ensureAudioFile：并发请求共享一次下载，落盘为最终文件（无 .part 残留）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-audio-cache-'));
  let calls = 0;
  const library = { findLocalPath: () => null } as unknown as Library;
  const manager = {
    getMediaSource: async () => {
      calls += 1;
      return { url: DATA_URL };
    },
  } as unknown as Pick<PluginManager, 'getMediaSource'>;

  try {
    const [first, second] = await Promise.all([
      ensureAudioFile(ITEM, library, manager, { cacheRoot: root }),
      ensureAudioFile(ITEM, library, manager, { cacheRoot: root }),
    ]);
    assert.equal(calls, 1, '同一曲目并发只下载一次');
    assert.equal(first.path, second.path);
    assert.equal(first.source, 'stream');
    assert.equal(fs.readFileSync(first.path, 'utf8'), 'ABCD');
    const files = fs.readdirSync(path.dirname(first.path));
    assert.deepEqual(files.sort(), ['source.bin']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ensureAudioFile：调用者提前取消时快速失败，不把取消当成音源故障', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-audio-cache-'));
  const library = { findLocalPath: () => null } as unknown as Library;
  const manager = {
    getMediaSource: () => new Promise(() => undefined),
  } as unknown as Pick<PluginManager, 'getMediaSource'>;
  const controller = new AbortController();
  const pending = ensureAudioFile(ITEM, library, manager, {
    cacheRoot: root,
    signal: controller.signal,
  });
  controller.abort(new Error('取消测试'));
  await assert.rejects(pending, /取消测试/);
  fs.rmSync(root, { recursive: true, force: true });
});
