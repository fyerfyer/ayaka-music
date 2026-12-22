import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyFocus } from './focus.js';

test('applyFocus：中英文 token 大小写不敏感，命中表格行并保留表头与文档顺序', () => {
  const content = [
    '# HULOTTE 作品列表',
    '',
    '这里是前言段落，不应出现在聚焦结果中。',
    '',
    '| 发售日 | 作品名 | 主题歌 |',
    '| --- | --- | --- |',
    '| 2010-11-26 | With Ribbon | Time is |',
    '| 2021-05-28 | 俺の恋天使、はじめました。 | Precious |',
    '| 2024-06-28 | 俺の瞳で丸裸！ | X-ray |',
  ].join('\n');
  const result = applyFocus(content, '  with, RIBBON! ', 4000);
  assert.equal(result.matched, true);
  assert.equal(result.truncated, false);
  assert.equal(result.totalChars, result.content.length);
  assert.match(result.content, /\| 发售日 \| 作品名 \| 主题歌 \|/);
  assert.match(result.content, /\| --- \| --- \| --- \|/);
  assert.match(result.content, /With Ribbon \| Time is/);
  assert.ok(result.content.indexOf('发售日') < result.content.indexOf('With Ribbon'));
  assert.ok(!result.content.includes('前言段落'));
  assert.ok(!result.content.includes('恋天使'));
  assert.ok(!result.content.includes('X-ray'));

  const cjk = applyFocus(content, '恋天使', 4000);
  assert.equal(cjk.matched, true);
  assert.match(cjk.content, /俺の恋天使、はじめました。/);
  assert.ok(!cjk.content.includes('With Ribbon'));
  assert.ok(!cjk.content.includes('X-ray'));
});

test('applyFocus：命中 Markdown 标题时返回该章节，不带入其他章节', () => {
  const content = [
    '前言文本不应出现。',
    '',
    '## 主题歌',
    '',
    'Time is here',
    '',
    '演唱：某某',
    '',
    '## 其他',
    '',
    '其他内容不应出现。',
  ].join('\n');
  const result = applyFocus(content, '主题歌', 4000);
  assert.equal(result.matched, true);
  assert.match(result.content, /^## 主题歌/m);
  assert.match(result.content, /Time is here/);
  assert.match(result.content, /演唱：某某/);
  assert.ok(!result.content.includes('前言文本'));
  assert.ok(!result.content.includes('## 其他'));
  assert.ok(!result.content.includes('其他内容'));
});

test('applyFocus：命中正文时保留上级标题，且不返回无关段落', () => {
  const content = [
    '# HULOTTE',
    '',
    '介绍段落。',
    '',
    '## 主题歌',
    '',
    '主题歌：Precious',
    '',
    '## 其他',
    '',
    '无关内容。',
  ].join('\n');
  const result = applyFocus(content, 'Precious', 4000);
  assert.equal(result.matched, true);
  assert.match(result.content, /# HULOTTE/);
  assert.match(result.content, /## 主题歌/);
  assert.match(result.content, /主题歌：Precious/);
  assert.ok(!result.content.includes('介绍段落'));
  assert.ok(!result.content.includes('无关内容'));
});

test('applyFocus：无匹配/空白标点 focus 回退原文截断并标记 matched=false', () => {
  const content = '第一行\n第二行 😀 unique\n第三行';
  const noMatch = applyFocus(content, '完全不存在的词', 4000);
  assert.deepEqual(noMatch, {
    content,
    totalChars: content.length,
    truncated: false,
    matched: false,
  });

  const punctuationOnly = applyFocus(content, '  ... !!! ', 4000);
  assert.equal(punctuationOnly.matched, false);
  assert.equal(punctuationOnly.content, content);

  const longContent = '字'.repeat(7000);
  const truncated = applyFocus(longContent, '不存在', 500);
  assert.equal(truncated.matched, false);
  assert.equal(truncated.content.length, 500);
  assert.equal(truncated.totalChars, 7000);
  assert.equal(truncated.truncated, true);
});

test('applyFocus：maxChars 在 500/4000/6000 截断命中文段并保持 surrogate 安全', () => {
  const content = `# 标题\n\n唯一词 ${'字'.repeat(7000)}`;
  for (const maxChars of [500, 4000, 6000]) {
    const result = applyFocus(content, '唯一词', maxChars);
    assert.equal(result.matched, true);
    assert.equal(result.content.length, maxChars, `maxChars=${maxChars}`);
    assert.equal(result.truncated, true);
    assert.ok(result.totalChars > maxChars);
    assert.ok(result.content.startsWith('# 标题\n\n唯一词 '));
  }

  const emojiContent = `${'字'.repeat(499)}😀尾`;
  const emoji = applyFocus(emojiContent, '字', 500);
  assert.equal(emoji.matched, true);
  assert.equal(emoji.content.length, 499);
  assert.equal(emoji.truncated, true);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji.content));
  assert.ok(!/[\uDC00-\uDFFF]/.test(emoji.content.slice(-1)));
});

test('applyFocus：CRLF 归一化，单个表格行命中不返回整张大表', () => {
  const rows = Array.from(
    { length: 100 },
    (_, i) => `| 作品${i} | 2020-${String((i % 12) + 1).padStart(2, '0')} | 说明${i} |`,
  );
  const content = [
    '| 作品名 | 日期 | 说明 |',
    '| --- | --- | --- |',
    ...rows,
  ].join('\r\n');
  const result = applyFocus(content, '作品42', 4000);
  assert.equal(result.matched, true);
  assert.ok(!result.content.includes('\r'));
  assert.match(result.content, /\| 作品名 \| 日期 \| 说明 \|/);
  assert.match(result.content, /\| 作品42 \|/);
  assert.ok(!result.content.includes('| 作品41 |'));
  assert.ok(!result.content.includes('| 作品43 |'));
  assert.ok(result.content.split('\n').length < 10);

  const crlfHeading = '# 主题歌\r\n\r\nTime is here\r\n\r\n# 其他\r\n\r\n其他内容\r\n';
  const heading = applyFocus(crlfHeading, '主题歌', 4000);
  assert.equal(heading.matched, true);
  assert.ok(!heading.content.includes('\r'));
  assert.equal(heading.content, '# 主题歌\n\nTime is here');
});

test('applyFocus：无 Markdown 分隔线的本地表格只返回命中行 + 首行上下文，不展开整表', () => {
  const content = [
    '作品名 | 主题歌 | 歌手',
    'With Ribbon | Dear | Duca',
    '妹のおかげ | 僕に恋して! | 遥そら',
    '俺の瞳で丸裸 | X-ray | 明羽杏子',
  ].join('\n');
  const headerHit = applyFocus(content, '作品名', 4000);
  assert.equal(headerHit.matched, true);
  assert.match(headerHit.content, /作品名 \| 主题歌 \| 歌手/);
  assert.ok(!headerHit.content.includes('With Ribbon'));
  assert.ok(!headerHit.content.includes('X-ray'));

  const rowHit = applyFocus(content, 'X-ray', 4000);
  assert.equal(rowHit.matched, true);
  assert.match(rowHit.content, /作品名 \| 主题歌 \| 歌手/);
  assert.match(rowHit.content, /X-ray/);
  assert.ok(!rowHit.content.includes('With Ribbon'));
});
