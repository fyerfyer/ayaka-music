import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSyncedLrc, parseLrc, parsePlainLyrics, synthesizePlainLrc } from './lrc.js';

test('parsePlainLyrics：剥 LrcApi [!text]、LRC 标签/元信息与制作名单', () => {
  assert.deepEqual(
    parsePlainLyrics('[!text]作词 : 安部大希\n作曲 : GAK\n\n舞い 祈れ 舞い 願え\n勇往邁進 頂まで'),
    ['舞い 祈れ 舞い 願え', '勇往邁進 頂まで'],
  );
  assert.deepEqual(parsePlainLyrics('[ti:x]\n[00:01.00]'), []);
  assert.equal(isSyncedLrc('作词 : x\n舞い 祈れ'), false);
  assert.equal(isSyncedLrc('[00:01.00]舞い 祈れ'), true);
});

test('synthesizePlainLrc：按曲目时长均匀铺时间轴，仅作对齐先验', () => {
  const lrc = synthesizePlainLrc(['a', 'b', 'c'], 100);
  const lines = parseLrc(lrc, { duration: 100 });
  assert.equal(lines.length, 3);
  assert.equal(lines[0]!.time, 0);
  assert.equal(lines[2]!.time, 98);
  assert.ok(lines[0]!.time < lines[1]!.time && lines[1]!.time < lines[2]!.time);
  assert.equal(synthesizePlainLrc([], 100), '');
});
