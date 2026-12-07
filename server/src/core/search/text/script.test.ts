import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectScriptFamily,
  lyricsLanguageMismatch,
  lyricsScriptAffinity,
  scriptAffinity,
} from './script.js';

test('detectScriptFamily：假名/韩文/汉字/拉丁/混合', () => {
  assert.equal(detectScriptFamily('夜に駆ける'), 'ja');
  assert.equal(detectScriptFamily('YOASOBI アイドル'), 'ja');
  assert.equal(detectScriptFamily('아이돌'), 'ko');
  assert.equal(detectScriptFamily('向夜晚奔去'), 'zh');
  assert.equal(detectScriptFamily('YOASOBI'), 'latin');
  assert.equal(detectScriptFamily('群青 YOASOBI'), 'mixed');
  assert.equal(detectScriptFamily(''), 'unknown');
});

test('scriptAffinity：日文查询压同名中文，中文查询不误伤日文原曲', () => {
  assert.ok(scriptAffinity('夜に駆ける', '夜に駆ける') > 0);
  assert.ok(scriptAffinity('夜に駆ける', '向夜晚奔去') < 0);
  assert.equal(scriptAffinity('群青', '群青'), 6);
  assert.equal(scriptAffinity('群青', '群青 (YOASOBI)'), 0);
});

test('lyricsScriptAffinity / lyricsLanguageMismatch', () => {
  assert.ok(lyricsScriptAffinity('夜に駆ける YOASOBI', '夜に駆ける') > 0);
  assert.ok(lyricsScriptAffinity('夜に駆ける YOASOBI', '向夜晚奔去') < 0);
  assert.equal(lyricsLanguageMismatch('夜に駆ける YOASOBI', '[00:01.00]向夜晚奔去'), true);
  assert.equal(lyricsLanguageMismatch('夜に駆ける YOASOBI', '[00:01.00]夜に駆ける'), false);
});
