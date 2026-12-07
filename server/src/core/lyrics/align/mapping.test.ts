import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLrc, toLrc } from '../lrc.js';
import {
  applyAlignment,
  createAlignmentMapping,
  mapLrcWithMapping,
  prepareAlignmentInput,
  type AlignedLineResult,
} from './mapping.js';

function lines(times: number[], texts?: string[]): string {
  return toLrc(times.map((time, index) => ({ time, text: texts?.[index] ?? `line-${index}` })));
}

function matched(start: number | null): AlignedLineResult {
  return { start, matched: start !== null };
}

test('prepareAlignmentInput：过滤制作名单/空行，保留原数组下标', () => {
  const base = parseLrc(
    '[00:00.00]作词 : にゃるら\n[00:01.00]\n[00:02.00]本文\n[00:03.00]作曲 : Aiobahn',
  );
  const inputs = prepareAlignmentInput(base);
  assert.deepEqual(inputs, [{ baseIndex: 2, text: '本文' }]);
});

test('applyAlignment：未匹配行按原始相对间距映射，不再压成同一时间戳', () => {
  const base = lines([10, 20, 30, 40, 50]);
  const result = applyAlignment(base, null, null, [
    matched(12),
    matched(null),
    matched(null),
    matched(null),
    matched(52),
  ]);
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  const times = parseLrc(result.lrc).map((line) => line.time);
  assert.deepEqual(times, [12, 22, 32, 42, 52]);
  assert.equal(new Set(times).size, times.length, '不应产生新的重复时间戳');
  assert.equal(result.anchors.length, 2);
});

test('applyAlignment：被错误拉到间奏后的匹配点会被稳健拟合识别为 outlier', () => {
  const base = lines([10, 20, 30, 40, 50, 60]);
  // 40s 这一行被对到 105s（典型：ASR 把间奏后的段落当成这一行），其余锚点只整体 +2s
  const result = applyAlignment(base, null, null, [
    matched(12),
    matched(22),
    matched(32),
    matched(105),
    matched(52),
    matched(62),
  ]);
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  const times = parseLrc(result.lrc).map((line) => line.time);
  assert.equal(times[3], 42, 'outlier 应按相邻锚点映射回 42s，而不是 105s');
  assert.ok(result.quality.outliers >= 1);
  assert.ok(result.quality.slope > 0.95 && result.quality.slope < 1.05);
});

test('applyAlignment：译文/罗马音按旧时间映射，不按行位置也不丢弃', () => {
  const base = lines([1, 2, 3]);
  const result = applyAlignment(
    base,
    '[00:01.00]一\n[00:02.00]二\n[00:03.00]三',
    '[00:01.00]ichi\n[00:03.00]san',
    [matched(11), matched(12), matched(13)],
  );
  assert.equal(result.accepted, true);
  if (!result.accepted) return;
  assert.deepEqual(parseLrc(result.tlyric!).map((line) => [line.time, line.text]), [
    [11, '一'],
    [12, '二'],
    [13, '三'],
  ]);
  // 罗马音跳过第二行，仍然保留两行，不去按位置硬塞
  assert.deepEqual(parseLrc(result.romalrc!).map((line) => [line.time, line.text]), [
    [11, 'ichi'],
    [13, 'san'],
  ]);
});

test('applyAlignment：匹配率过低/大量塌缩时拒绝，调用方保留原始歌词', () => {
  const base = lines([10, 20, 30, 40, 50, 60, 70, 80]);
  const collapsed = applyAlignment(
    base,
    null,
    null,
    Array.from({ length: 8 }, () => matched(5)),
  );
  assert.equal(collapsed.accepted, false);
  if (collapsed.accepted) return;
  assert.ok(collapsed.quality.reason);

  const lowMatch = applyAlignment(base, null, null, [matched(10), ...Array(7).fill(matched(null))]);
  assert.equal(lowMatch.accepted, false);
});

test('createAlignmentMapping：单锚点退化为整体偏移', () => {
  const mapping = createAlignmentMapping(lines([10, 20, 30]), [
    matched(15),
    matched(null),
    matched(null),
  ]);
  assert.ok(mapping);
  assert.equal(mapping!.quality.accepted, true);
  assert.equal(mapping!.mapTime(10), 15);
  assert.equal(mapping!.mapTime(20), 25);
});

test('mapLrcWithMapping：AI 补翻在自动对齐之后写入时映射到对齐轴', () => {
  const anchors = [
    { oldTime: 1, newTime: 11 },
    { oldTime: 2, newTime: 12 },
    { oldTime: 3, newTime: 13 },
  ];
  const mapped = mapLrcWithMapping('[00:01.00]一\n[00:03.00]三', anchors, 1, 10);
  assert.deepEqual(parseLrc(mapped).map((line) => [line.time, line.text]), [
    [11, '一'],
    [13, '三'],
  ]);
});
