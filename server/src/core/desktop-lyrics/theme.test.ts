import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeThemeCss, renderFontOverrideCss, resolveFontSizes } from './theme.js';

test('resolveFontSizes：钳制主字号，副字号默认 0.7 倍', () => {
  assert.deepEqual(resolveFontSizes({ fontSize: 10, secondaryFontSize: 0 }), {
    fontSize: 18,
    secondaryFontSize: 13,
  });
  assert.deepEqual(resolveFontSizes({ fontSize: 40, secondaryFontSize: 20 }), {
    fontSize: 40,
    secondaryFontSize: 20,
  });
});

test('renderFontOverrideCss：只输出字号，不写颜色/背景', () => {
  const css = renderFontOverrideCss({ fontSize: 32, secondaryFontSize: 0 });
  assert.match(css, /label#above \{\n  font-size: 32px;/);
  assert.match(css, /label#below \{\n  font-size: 22px;/);
  assert.doesNotMatch(css, /background|color:|border|shadow/);
});

test('composeThemeCss：保留基础主题并在末尾覆盖字号', () => {
  const base = 'label#above { font-size: 28px; color: red; }\n';
  const css = composeThemeCss(base, { fontSize: 40, secondaryFontSize: 28 });
  assert.ok(css.startsWith(base.trimEnd()));
  assert.match(css, /font-size: 40px/);
  assert.match(css, /font-size: 28px/);
  assert.ok(css.indexOf('font-size: 40px') > css.indexOf('font-size: 28px'));
});
