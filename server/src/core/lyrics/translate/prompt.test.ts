import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTranslateMessages } from './prompt.js';

test('buildTranslateMessages：歌曲上下文放在 user，system 保持静态', () => {
  const messages = buildTranslateMessages(['青', ''], { title: '群青', artist: 'YOASOBI' });
  assert.equal(messages[0]!.role, 'system');
  const system = messages[0]!.content as string;
  const user = messages[1]!.content as string;
  assert.ok(system.includes('编号|原文'));
  assert.ok(!system.includes('歌名：群青'));
  assert.ok(user.includes('歌名：群青'));
  assert.ok(user.includes('艺术家：YOASOBI'));
  assert.ok(user.includes('1|青'));
  assert.ok(user.includes('2|'));
});
