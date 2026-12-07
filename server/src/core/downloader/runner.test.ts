import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import {
  sanitizeFileName,
  renderTemplate,
  buildTargetPath,
  buildYtDlpArgs,
  parseYtDlpLine,
  type DownloadOptions,
} from './runner.js';

const OPTS: DownloadOptions = {
  dir: '/music',
  template: '{platform}/{artist}/{title}',
  format: 'mp3',
  quality: '320K',
};

function item(partial: Partial<MusicItem> = {}): MusicItem {
  return { platform: 'bilibili', id: 'BV1', title: '歌', artist: '手', ...partial };
}

test('sanitizeFileName：非法字符与危险形态', () => {
  assert.equal(sanitizeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j');
  assert.equal(sanitizeFileName('  hello world  '), 'hello world');
  assert.equal(sanitizeFileName('..'), 'untitled');
  assert.equal(sanitizeFileName(''), 'untitled');
  assert.equal(sanitizeFileName('.hidden'), 'hidden');
  assert.equal(sanitizeFileName('日本語の歌'), '日本語の歌');
  assert.equal(sanitizeFileName('a\u0001b'), 'a_b');
});

test('renderTemplate / buildTargetPath：变量替换与扩展名', () => {
  assert.equal(renderTemplate('{a}-{b}-{c}', { a: '1', b: '2' }), '1-2-{c}');
  const p = buildTargetPath(item({ title: '曲/名', artist: '歌:手' }), OPTS);
  assert.equal(p, '/music/bilibili/歌_手/曲_名.mp3');
  const flat = buildTargetPath(item(), { ...OPTS, template: '{title}' });
  assert.equal(flat, '/music/歌.mp3');
  // 用户设置的 format 含路径分隔符时不得逃逸出下载目录
  const evil = buildTargetPath(item(), { ...OPTS, format: '../../etc/x' });
  assert.equal(evil, '/music/bilibili/手/歌.etcx');
  const dotdot = buildTargetPath(item(), { ...OPTS, format: '..' });
  assert.equal(dotdot, '/music/bilibili/手/歌.mp3', '纯点号回退默认 mp3');
});

test('buildYtDlpArgs：参数组装（含 URL 前置 -- 防注入误解析）', () => {
  const args = buildYtDlpArgs('https://www.bilibili.com/video/BV1', '/tmp/work/audio', OPTS);
  assert.deepEqual(args, [
    '--no-playlist',
    '--newline',
    '--progress-template',
    '%(progress)json',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '320K',
    '-o',
    '/tmp/work/audio.%(ext)s',
    '--',
    'https://www.bilibili.com/video/BV1',
  ]);
});

test('parseYtDlpLine：真实 yt-dlp JSON 进度行', () => {
  // 样本取自 yt-dlp --progress-template "%(progress)json" 实际输出
  const downloading = parseYtDlpLine(
    '{"status": "downloading", "downloaded_bytes": 3145728, "total_bytes": 7340032, "_percent_str": " 42.9%", "_speed_str": " 1.2MiB/s", "_eta_str": "00:03", "speed": 1258291}',
  );
  assert.equal(downloading?.status, 'downloading');
  assert.ok(Math.abs(downloading!.percent! - 0.429) < 0.001);
  assert.equal(downloading!.totalBytes, 7340032);
  assert.equal(downloading!.speed, 1258291);

  const finished = parseYtDlpLine('{"status": "finished", "downloaded_bytes": 7340032, "_percent_str": "100.0%"}');
  assert.equal(finished?.status, 'finished');
  assert.equal(finished?.percent, 1);

  // 无 total 时 percent 为 null，不抛错
  const noTotal = parseYtDlpLine('{"status": "downloading", "downloaded_bytes": 100, "total_bytes": null, "_percent_str": "  0.0%"}');
  assert.equal(noTotal?.percent, 0);

  // 非 JSON 行（[download] 开头等）返回 null
  assert.equal(parseYtDlpLine('[download] Destination: /tmp/x'), null);
  assert.equal(parseYtDlpLine('not json'), null);
  assert.equal(parseYtDlpLine(''), null);
});

test('buildTargetPath：拒绝越出下载目录的模板（../、绝对路径、符号链接）', () => {
  assert.throws(() => buildTargetPath(item(), { ...OPTS, template: '../etc/{title}' }), /\.\./);
  assert.throws(() => buildTargetPath(item(), { ...OPTS, template: 'a/../../x/{title}' }), /\.\./);
  assert.throws(() => buildTargetPath(item(), { ...OPTS, template: '/etc/{title}' }), /相对路径/);
  assert.throws(() => buildTargetPath(item(), { ...OPTS, template: 'C:\\music\\{title}' }), /相对路径/);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-dl-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-dl-outside-'));
  fs.symlinkSync(outside, path.join(root, 'link'), 'dir');
  try {
    assert.throws(
      () => buildTargetPath(item(), { ...OPTS, dir: root, template: 'link/{title}' }),
      /超出下载目录/,
      '符号链接指向目录外时必须拒绝',
    );
    const inside = buildTargetPath(item(), { ...OPTS, dir: root, template: '{title}' });
    assert.equal(inside, path.join(root, '歌.mp3'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
