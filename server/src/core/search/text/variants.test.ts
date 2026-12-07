import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  foldVariants,
  normalizeFolded,
  queryVariants,
  stripChannelDecorations,
} from './variants.js';

test('foldVariants：日文新字体/繁体折叠到简体', () => {
  assert.equal(foldVariants('示例計画'), '示例计划');
  assert.equal(foldVariants('示例計畫'), '示例计划');
  assert.equal(foldVariants('楽園 図書館 変態'), '乐园 图书馆 变态');
  assert.equal(normalizeFolded('【自用】示例計画'), '自用示例计划');
});

test('queryVariants：简体查询会生成日文新字体检索变体', () => {
  const variants = queryVariants('示例计划', 4);
  assert.ok(variants.includes('示例计划'));
  assert.ok(variants.includes('示例計画'));
  // 日文查询也要反向生成简体，避免只搜日文时漏掉中文频道。
  assert.ok(queryVariants('示例計画', 4).includes('示例计划'));
});

test('stripChannelDecorations：去掉自用/自收集装饰，不误删身份信号', () => {
  assert.equal(stripChannelDecorations('【自用】示例計画'), '示例計画');
  assert.equal(stripChannelDecorations('[自收集]Alpha'), 'alpha');
  assert.equal(stripChannelDecorations('神椿/示例计划'), '神椿 示例计划');
  // 个人向/粉丝是身份信号，不能剥掉；否则粉丝频道会被误判成本人。
  assert.equal(stripChannelDecorations('Alpha个人向'), 'alpha个人向');
});
