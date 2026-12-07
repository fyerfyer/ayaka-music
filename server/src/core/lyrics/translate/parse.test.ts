import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignTranslatedLines, parseTranslatedText } from './parse.js';

test('parseTranslatedText：编号行对齐，缺行/重复/越界视为失败', () => {
  assert.deepEqual(parseTranslatedText('1|一\n2|二', 2), ['一', '二']);
  assert.deepEqual(parseTranslatedText('```text\n1｜一\n2、二\n```', 2), ['一', '二']);
  assert.deepEqual(parseTranslatedText('说明\n1. 一\n2）二', 2), ['一', '二']);
  assert.deepEqual(parseTranslatedText('１|一\n２|二', 2), ['一', '二']);
  assert.equal(parseTranslatedText('1|一', 2), null);
  assert.equal(parseTranslatedText('1|一\n1|重复', 2), null);
  assert.equal(parseTranslatedText('1|一\n3|三', 2), null);
  assert.equal(parseTranslatedText('无法翻译', 1), null);
});

test('alignTranslatedLines：按编号恢复顺序，缺行/重复/越界视为失败', () => {
  assert.deepEqual(
    alignTranslatedLines(
      [
        { i: 2, text: '二' },
        { i: 1, text: '一' },
      ],
      2,
    ),
    ['一', '二'],
  );
  assert.equal(alignTranslatedLines([{ i: 1, text: '一' }], 2), null);
  assert.equal(
    alignTranslatedLines(
      [
        { i: 1, text: '一' },
        { i: 1, text: '重复' },
      ],
      2,
    ),
    null,
  );
  assert.deepEqual(alignTranslatedLines(['一', '二'], 2), ['一', '二']);
});
