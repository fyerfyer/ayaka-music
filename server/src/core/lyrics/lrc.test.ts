import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLineIndex,
  extractCredits,
  isNonLyricLine,
  mergeTracks,
  parseLrc,
  parseTimestampTag,
  primaryCredits,
  selectDisplayLines,
  shiftLrc,
  toLrc,
} from './lrc.js';

test('parseLrc：基础行 / 排序 / 多时间戳', () => {
  const lines = parseLrc('[00:12.34]第二行\n[00:01.00]第一行\n[00:03.00][00:05.00]重复行');
  assert.deepEqual(lines, [
    { time: 1, text: '第一行' },
    { time: 3, text: '重复行' },
    { time: 5, text: '重复行' },
    { time: 12.34, text: '第二行' },
  ]);
});

test('parseLrc：元信息行与空行跳过；空文本行保留（间奏占位）', () => {
  const lines = parseLrc('[ti:歌名]\n[ar:歌手]\n\n[00:10.00]\n[00:20.00]正文');
  assert.deepEqual(lines, [
    { time: 10, text: '' },
    { time: 20, text: '正文' },
  ]);
});

test('parseLrc：小时段与毫秒（第三段带小数点）', () => {
  const lines = parseLrc('[01:02:03.500]长格式');
  assert.equal(lines[0]!.time, 3723.5);
});

test('parseLrc：`[mm:ss:cc]` 按 mm:ss:cc 语义解释（第三段厘秒）', () => {
  const lines = parseLrc('[00:00:47]a\n[00:03:20]b\n[01:20:94]c');
  assert.deepEqual(lines.map((l) => l.time), [0.47, 3.2, 80.94]);
  assert.deepEqual(parseLrc('[01:02:03]d', { duration: 70 }).map((l) => l.time), [62.03]);
  // 长音频里同样的标签才优先按小时解释
  assert.deepEqual(parseLrc('[01:02:03]d', { duration: 5000 }).map((l) => l.time), [3723]);
});

test('parseTimestampTag：非法标签返回 null', () => {
  assert.equal(parseTimestampTag('[00:99.00]'), null);
  assert.equal(parseTimestampTag('[00:01:999]'), null);
  assert.equal(parseTimestampTag('[nope]'), null);
});

test('parseLrc：`[offset:±ms]` 应用于全部行；增强 LRC 词标签剥掉', () => {
  const lines = parseLrc('[offset:+250]\n[00:01.00]<00:01.00>你<00:01.50>好');
  assert.deepEqual(lines, [{ time: 1.25, text: '你好' }]);
});

test('parseLrc：无时间戳文本整体为空', () => {
  assert.deepEqual(parseLrc('纯文本\n[ti:x]'), []);
  assert.deepEqual(parseLrc(null), []);
  assert.deepEqual(parseLrc(''), []);
});

test('toLrc：与 parseLrc 往返一致（厘秒精度）', () => {
  const src = '[00:01.00]あ\n[01:12.34]い';
  const out = toLrc(parseLrc(src));
  assert.equal(out, '[00:01.00]あ\n[01:12.34]い');
});

test('toLrc：四舍五入进位不会产生 .100 / 60 秒', () => {
  assert.equal(toLrc([{ time: 1.999, text: 'a' }]), '[00:02.00]a');
  assert.equal(toLrc([{ time: 59.999, text: 'b' }]), '[01:00.00]b');
});

test('shiftLrc：整体平移并钳到 0', () => {
  assert.equal(shiftLrc('[00:01.00]a\n[00:02.00]b', 500), '[00:01.50]a\n[00:02.50]b');
  assert.equal(shiftLrc('[00:00.10]a', -500), '[00:00.00]a');
});

test('mergeTracks：三轨按时间戳对齐合并', () => {
  const lrc = '[00:01.00]青\n[00:05.00]藍';
  const tlyric = '[00:01.00]blue\n[00:05.00]azure';
  const romalrc = '[00:01.00]ao';
  const merged = mergeTracks(lrc, tlyric, romalrc);
  assert.deepEqual(merged, [
    { time: 1, text: '青', translation: 'blue', roman: 'ao' },
    { time: 5, text: '藍', translation: 'azure', roman: null },
  ]);
});

test('mergeTracks：同一时间戳多行一对一消费（不再 last-wins）', () => {
  const lrc = '[00:46.20]a\n[00:46.20]b\n[00:46.20]c\n[00:51.52]d';
  const tlyric = '[00:46.20]A\n[00:46.20]B\n[00:46.20]C\n[00:51.52]D';
  const merged = mergeTracks(lrc, tlyric, null);
  assert.deepEqual(
    merged.map((line) => line.translation),
    ['A', 'B', 'C', 'D'],
  );
});

test('mergeTracks：制作名单不消费译文（5.12 组里作曲/编曲/正文同时间）', () => {
  const merged = mergeTracks(
    '[00:05.12]作曲 : Aiobahn\n[00:05.12]编曲 : Aiobahn\n[00:05.12]正文',
    '[00:05.12]这是正文的译文',
    null,
  );
  assert.deepEqual(
    merged.map((line) => line.translation),
    [null, null, '这是正文的译文'],
  );
});

test('mergeTracks：译文缺行/多行/150ms 抖动', () => {
  const merged = mergeTracks(
    '[00:01.00]a\n[00:02.00]b\n[00:03.00]c',
    '[00:01.10]A\n[00:03.00]C',
    null,
  );
  assert.deepEqual(
    merged.map((line) => line.translation),
    ['A', null, 'C'],
  );
  // 译文多出的孤儿行不会串到后面的原文行
  const orphan = mergeTracks('[00:02.00]b', '[00:01.00]orphan', null);
  assert.equal(orphan[0]!.translation, null);
});

test('currentLineIndex：边界（首行前 / 精确命中 / 末行后 / 空列表）', () => {
  const lines = [{ time: 1 }, { time: 3 }, { time: 5 }];
  assert.equal(currentLineIndex(lines, 0.5), -1);
  assert.equal(currentLineIndex(lines, 1), 0);
  assert.equal(currentLineIndex(lines, 4.99), 1);
  assert.equal(currentLineIndex(lines, 999), 2);
  assert.equal(currentLineIndex([], 1), -1);
});

test('isNonLyricLine：只过滤“制作字段 + 冒号”，不误伤正文', () => {
  assert.equal(isNonLyricLine('作词 : 某人'), true);
  assert.equal(isNonLyricLine('Lyrics: someone'), true);
  assert.equal(isNonLyricLine('歌：某人'), true);
  assert.equal(isNonLyricLine('歌を歌う'), false);
  assert.equal(isNonLyricLine('爱：这行是歌词'), false);
  assert.equal(isNonLyricLine('---'), true);
});

test('extractCredits：提取词曲编并去重，忽略时间戳与普通正文', () => {
  const credits = extractCredits(
    '[ti:歌]\n[00:00.00] 作词 : MIMI\n[00:01.00] 作曲 : MIMI\n[00:02.00] 编曲 : 某人\n[00:03.00] 正文\n[00:04.00] 作词 : MIMI',
  );
  assert.deepEqual(credits, [
    { role: '作词', value: 'MIMI' },
    { role: '作曲', value: 'MIMI' },
    { role: '编曲', value: '某人' },
  ]);
  assert.deepEqual(primaryCredits(credits).map((credit) => credit.role), ['作词', '作曲', '编曲']);
});

test('selectDisplayLines：只保留正文前的词曲编，正文后 credits 丢弃', () => {
  const merged = mergeTracks(
    [
      '[00:00.00] 作词 : MIMI',
      '[00:01.00] 作曲 : MIMI',
      '[00:02.00] 制作人 : 某人',
      '[00:12.00] 朝が怖い',
      '[00:20.00] 作曲 : 后置',
    ].join('\n'),
    null,
    null,
  );
  assert.deepEqual(
    selectDisplayLines(merged).map((line) => line.text),
    ['作词 : MIMI', '作曲 : MIMI', '朝が怖い'],
  );
});

test('selectDisplayLines：没有正文时保留词曲编，并丢弃分隔线', () => {
  const merged = mergeTracks(
    '[00:00.00] ---\n[00:01.00] 作词 : A\n[00:02.00] 编曲 : B\n[00:03.00] 混音 : C',
    null,
    null,
  );
  assert.deepEqual(
    selectDisplayLines(merged).map((line) => line.text),
    ['作词 : A', '编曲 : B'],
  );
});
