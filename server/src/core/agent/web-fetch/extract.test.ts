import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FETCH_MAX_CHARS,
  MAX_FETCH_MAX_CHARS,
  MAX_FETCH_SOURCE_CHARS,
  extractReadableContent,
  normalizePlainText,
} from './extract.js';

const MOEGIRL_LIKE_HTML = `<!doctype html>
<html>
  <head>
    <title>HULOTTE - 萌娘百科 万物皆可萌的百科全书</title>
    <style>
      .mw-parser-output .table-na{display:none}
      @media (max-width:720px){.wikitable{font-size:12px}}
    </style>
    <script>window.__SECRET_NOISE__ = "SCRIPT_SHOULD_NOT_APPEAR";</script>
  </head>
  <body>
    <nav>NAV_NOISE 首页 分类 随机页面</nav>
    <main>
      <h1>HULOTTE</h1>
      <p>HULOTTE是日本的游戏品牌，下面列出该品牌的作品列表。</p>
      <table class="wikitable">
        <caption>作品列表</caption>
        <tr><th>发售日</th><th>作品名</th><th>备注</th></tr>
        <tr><td>2010-11-26</td><td>With Ribbon</td><td>出道作</td></tr>
        <tr><td>2021-05-28</td><td>俺の恋天使、はじめました。</td><td>恋天使</td></tr>
        <tr><td>2024-06-28</td><td>俺の瞳で丸裸！</td><td>最新作</td></tr>
      </table>
      <p>这里是补充正文内容，用于确保页面拥有足够的可读文本和上下文信息。这里是补充正文内容，用于确保页面拥有足够的可读文本和上下文信息。</p>
    </main>
    <aside>ASIDE_NOISE 侧栏推荐</aside>
    <form>FORM_NOISE 搜索框</form>
    <footer>FOOTER_NOISE 版权所有</footer>
    <noscript>NOSCRIPT_NOISE 开启JavaScript</noscript>
    <template>TEMPLATE_NOISE 模板内容</template>
  </body>
</html>`;

test('extractReadableContent：萌娘百科风格表格页保留全部作品行且去除噪声/CSS', () => {
  const result = extractReadableContent(MOEGIRL_LIKE_HTML);
  assert.match(result.title ?? '', /HULOTTE/);

  for (const work of ['With Ribbon', '俺の恋天使', '恋天使', '俺の瞳で丸裸']) {
    assert.ok(result.content.includes(work), `正文应包含作品信息: ${work}`);
  }

  const lines = result.content.split('\n');
  assert.ok(
    lines.some((line) => line.includes('2010-11-26') && line.includes('With Ribbon') && line.includes(' | ')),
    '作品表应保留带分隔符的表格行',
  );
  assert.ok(
    lines.some((line) => line.includes('2024-06-28') && line.includes('俺の瞳で丸裸')),
    '作品表每一行独立可读',
  );

  for (const noise of [
    'SCRIPT_SHOULD_NOT_APPEAR',
    'NAV_NOISE',
    'ASIDE_NOISE',
    'FORM_NOISE',
    'FOOTER_NOISE',
    'NOSCRIPT_NOISE',
    'TEMPLATE_NOISE',
    '.mw-parser-output',
    'display:none',
    '@media',
  ]) {
    assert.ok(!result.content.includes(noise), `正文不应包含噪声: ${noise}`);
  }
  assert.equal(result.totalChars, result.content.length);
  assert.equal(result.truncated, false);
});

test('extractReadableContent：Readability 返回 null 时回退清理后的 body 文本与 title/h1', () => {
  const fromBody = extractReadableContent(
    '<html><head><title>回退标题</title></head><body><textarea>只有表单控件里的回退正文内容</textarea></body></html>',
  );
  assert.equal(fromBody.title, '回退标题');
  assert.match(fromBody.content, /只有表单控件里的回退正文内容/);
  assert.equal(fromBody.truncated, false);

  const fromH1 = extractReadableContent(
    '<html><body><h1>只有 H1 的页面标题</h1><p>普通正文内容</p></body></html>',
  );
  assert.equal(fromH1.title, '只有 H1 的页面标题');
  assert.match(fromH1.content, /普通正文内容/);

  const tableFallback = extractReadableContent(
    '<html><body><table><tr><td>作品A</td><td>2020</td></tr><tr><td>作品B</td><td>2021</td></tr></table></body></html>',
  );
  assert.match(tableFallback.content, /作品A \| 2020/);
  assert.match(tableFallback.content, /作品B \| 2021/);
});

test('extractReadableContent：空 HTML、仅噪声/脚本样式页面不抛错且无噪声文本', () => {
  const empty = extractReadableContent('');
  assert.deepEqual(empty, { content: '', totalChars: 0, truncated: false });

  const noiseOnly = extractReadableContent(
    '<html><head><title>空页面</title><style>.x{color:red}</style></head><body><script>SCRIPT_ONLY_NOISE</script><nav>NAV_ONLY</nav></body></html>',
  );
  assert.equal(noiseOnly.content, '');
  assert.equal(noiseOnly.totalChars, 0);
  assert.equal(noiseOnly.truncated, false);
  assert.equal(noiseOnly.title, '空页面');
});

test('extractReadableContent：承载正文的 <template> 保留（萌娘百科式），短小模板噪声仍去除', () => {
  const rows = Array.from(
    { length: 6 },
    (_, i) =>
      `<tr><td>202${i}年</td><td>作品${i} - 很长的作品名称用于超过模板保留阈值并确保表格结构完整</td><td>说明${i}</td></tr>`,
  ).join('');
  const html = `<html><body>
    <template><div><h2>作品列表</h2><table>${rows}</table></div></template>
    <template>TINY_TEMPLATE_NOISE</template>
  </body></html>`;
  const result = extractReadableContent(html);
  for (let i = 0; i < 6; i += 1) {
    assert.ok(result.content.includes(`作品${i}`));
    assert.ok(result.content.includes(`202${i}年`));
  }
  assert.ok(result.content.includes(' | '), '展开模板后表格单元格应有分隔符');
  assert.ok(!result.content.includes('TINY_TEMPLATE_NOISE'));

  const hiddenTemplate = extractReadableContent(
    `<html><body><main><p>正常正文内容</p></main>
      <template hidden><div><h2>隐藏导航</h2><table>${Array.from(
        { length: 8 },
        (_, i) => `<tr><td><a href="/nav${i}">大号隐藏导航链接${i}很多文字</a></td><td>说明${i}</td></tr>`,
      ).join('')}</table></div></template>
    </body></html>`,
  );
  assert.ok(hiddenTemplate.content.includes('正常正文内容'));
  assert.ok(!hiddenTemplate.content.includes('隐藏导航'));
  assert.ok(!hiddenTemplate.content.includes('大号隐藏导航链接'));

  const outsideNavTable = extractReadableContent(
    `<html><body><main><div>article text</div></main><table><tr><td>NAVBOX_LINK_A</td><td>NAVBOX_LINK_B</td></tr></table></body></html>`,
  );
  assert.match(outsideNavTable.content, /article text/);
  assert.ok(!outsideNavTable.content.includes('NAVBOX_LINK_A'));
  assert.ok(!outsideNavTable.content.includes('NAVBOX_LINK_B'));
});

test('extractReadableContent：普通文本中的花括号/键值对不被 CSS 过滤误删', () => {
  const html = `<html><body><main>
    <p>The syntax is { name: value } and continues normally.</p>
    <p>Line start { color: red; } end</p>
    <p>JSON example: {"key": "value"}</p>
  </main></body></html>`;
  const result = extractReadableContent(html);
  assert.match(result.content, /The syntax is \{ name: value \} and continues normally\./);
  assert.match(result.content, /Line start \{ color: red; \} end/);
  assert.match(result.content, /JSON example: \{"key": "value"\}/);
  assert.ok(!result.content.includes('@media'));
});

test('extractReadableContent：标题截断到 300 字；截断正文不切坏 emoji surrogate pair', () => {
  const longTitle = '标'.repeat(400);
  const titleResult = extractReadableContent(
    `<html><head><title>${longTitle}</title></head><body><p>正文</p></body></html>`,
  );
  assert.equal(titleResult.title?.length, 300);
  assert.equal(titleResult.title, '标'.repeat(300));

  const emoji = '😀';
  const text = `${'a'.repeat(499)}${emoji}b`;
  const truncated = normalizePlainText(text, { maxChars: 500 });
  assert.equal(truncated.content, 'a'.repeat(499));
  assert.equal(truncated.totalChars, text.length);
  assert.equal(truncated.truncated, true);

  const titleBoundary = extractReadableContent(
    `<html><head><title>${'a'.repeat(299)}${emoji}tail</title></head><body><p>正文</p></body></html>`,
  );
  assert.equal(titleBoundary.title, 'a'.repeat(299));
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(titleBoundary.title ?? ''));
});

test('extractReadableContent：未闭合的泄漏 CSS 不吞掉后文；高链接密度但有标题的表格保留', () => {
  assert.equal(normalizePlainText('.a {\n后文正文').content, '后文正文');
  assert.match(normalizePlainText('.a { color: red;\n后文正文').content, /后文正文/);

  const links = Array.from(
    { length: 6 },
    (_, i) => `<tr><td><a href="/w${i}">作品链接${i}</a></td><td>202${i}</td></tr>`,
  ).join('');
  const html = `<html><body><main><h2>作品列表</h2><div class="wrapper"><table>${links}</table></div></main></body></html>`;
  const result = extractReadableContent(html);
  for (let i = 0; i < 6; i += 1) {
    assert.ok(result.content.includes(`作品链接${i}`), `应保留作品链接${i}`);
  }
});

test('extractReadableContent：过滤正文中泄漏的纯 CSS 规则文本', () => {
  const html = `<html><body><p>正文开始</p>
    <p>.mw-parser-output .table-na{display:none}
    @media (max-width:720px){
      .hidden{display:none}
    }
    正常结尾</p></body></html>`;
  const result = extractReadableContent(html);
  assert.ok(result.content.includes('正文开始'));
  assert.ok(result.content.includes('正常结尾'));
  assert.ok(!result.content.includes('.mw-parser-output'));
  assert.ok(!result.content.includes('display:none'));
  assert.ok(!result.content.includes('@media'));
});

test('extractReadableContent：maxChars 默认 4000、公开最大 6000，内部 clamp 到 [500, 12000] 并正确标记截断', () => {
  assert.equal(DEFAULT_FETCH_MAX_CHARS, 4000);
  assert.equal(MAX_FETCH_MAX_CHARS, 6000);
  assert.equal(MAX_FETCH_SOURCE_CHARS, 12000);

  const longText = '长'.repeat(13_000);
  const html = `<html><head><title>长页</title></head><body><p>${longText}</p></body></html>`;

  const byDefault = extractReadableContent(html);
  assert.equal(byDefault.content.length, 4000);
  assert.equal(byDefault.totalChars, 13_000);
  assert.equal(byDefault.truncated, true);

  const publicMax = extractReadableContent(html, { maxChars: MAX_FETCH_MAX_CHARS });
  assert.equal(publicMax.content.length, 6000);
  assert.equal(publicMax.totalChars, 13_000);
  assert.equal(publicMax.truncated, true);

  const lowerClamped = extractReadableContent(html, { maxChars: 10 });
  assert.equal(lowerClamped.content.length, 500);
  assert.equal(lowerClamped.totalChars, 13_000);
  assert.equal(lowerClamped.truncated, true);

  const upperClamped = extractReadableContent(html, { maxChars: 999_999 });
  assert.equal(upperClamped.content.length, 12_000);
  assert.equal(upperClamped.totalChars, 13_000);
  assert.equal(upperClamped.truncated, true);

  const noTruncate = extractReadableContent('<html><body><p>短正文</p></body></html>');
  assert.equal(noTruncate.content, '短正文');
  assert.equal(noTruncate.totalChars, 3);
  assert.equal(noTruncate.truncated, false);
});

test('normalizePlainText：归一化换行/空白、过滤 CSS、截断与 clamp', () => {
  const plain = normalizePlainText(
    '\uFEFF  第一段   文本  \r\n\r\n\r\n\r\n第二段\t结束  \n.mw-parser-output .table-na{display:none}\n@media (max-width:720px){\n.x{color:red}\n}\n第三段',
  );
  assert.equal(plain.content, '第一段 文本\n\n第二段 结束\n\n第三段');
  assert.equal(plain.totalChars, plain.content.length);
  assert.equal(plain.truncated, false);
  assert.equal(plain.title, undefined);

  const longText = '字'.repeat(1000);
  const clampedLow = normalizePlainText(longText, { maxChars: 10 });
  assert.equal(clampedLow.content.length, 500);
  assert.equal(clampedLow.totalChars, 1000);
  assert.equal(clampedLow.truncated, true);

  const exact = normalizePlainText('a'.repeat(500), { maxChars: 500 });
  assert.equal(exact.content.length, 500);
  assert.equal(exact.totalChars, 500);
  assert.equal(exact.truncated, false);

  const clampedHigh = normalizePlainText('a'.repeat(13_000), { maxChars: 99_999 });
  assert.equal(clampedHigh.content.length, 12_000);
  assert.equal(clampedHigh.totalChars, 13_000);
  assert.equal(clampedHigh.truncated, true);

  const empty = normalizePlainText('');
  assert.deepEqual(empty, { content: '', totalChars: 0, truncated: false });
});
