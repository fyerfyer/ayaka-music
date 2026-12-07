import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewLyrics } from './preview.js';

const lrc = [
  '[ti:明日の私に幸あれ]',
  '[00:00.00] 作词 : 玉屋2060%',
  '[00:00.50] 作曲',
  '[00:01.00] 半端ないぱっぱらっぱっぱらっぱらっ',
  '[00:02.00] 限界突破らっぱっぱらっぱっぱらっぱらっ',
  '[00:03.00] 毎日半端ないぱっぱらっぱっぱらっぱらっ',
  '[00:04.00] 最適温度 uh 遮るゴースト',
].join('\n');

test('previewLyrics：默认返回全部正文并过滤制作行', () => {
  assert.deepEqual(previewLyrics(lrc), [
    '半端ないぱっぱらっぱっぱらっぱらっ',
    '限界突破らっぱっぱらっぱっぱらっぱらっ',
    '毎日半端ないぱっぱらっぱっぱらっぱらっ',
    '最適温度 uh 遮るゴースト',
  ]);
});

test('previewLyrics：limit 用于 LLM 输入截断', () => {
  assert.deepEqual(previewLyrics(lrc, 2), [
    '半端ないぱっぱらっぱっぱらっぱらっ',
    '限界突破らっぱっぱらっぱっぱらっぱらっ',
  ]);
  assert.deepEqual(previewLyrics(lrc, 0), []);
});

test('previewLyrics：空歌词返回空数组', () => {
  assert.deepEqual(previewLyrics(undefined), []);
  assert.deepEqual(previewLyrics(''), []);
});
