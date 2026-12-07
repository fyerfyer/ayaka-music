import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceHints } from '../../agent/taste/load.js';
import {
  AI_COVER_RE,
  DEFAULT_FEMALE_VOICE_HINTS,
  DEFAULT_MALE_VOICE_HINTS,
  SYNTHETIC_VOICE_RE,
  detectVocalGender,
  hasMaleVoiceHint,
} from './signals.js';

test('parseVoiceHints：按女声/男声/组合分节解析列表', () => {
  const hints = parseVoiceHints(
    "# 声线备注\n\n## 女声\n- 歌手甲\n- 歌手乙\n\n## 男声\n- 歌手丙\n\n## 组合\n- μ's",
  );
  assert.deepEqual(hints.female, ['歌手甲', '歌手乙']);
  assert.deepEqual(hints.male, ['歌手丙']);
  assert.deepEqual(hints.group, ["μ's"]);
});

test('detectVocalGender：用户声线档案参与判断，未知保持 unknown', () => {
  assert.equal(detectVocalGender('歌手 A'), 'unknown');
  assert.equal(
    detectVocalGender('歌手 A', { male: ['歌手 A'] }),
    'male',
  );
  assert.equal(detectVocalGender('歌手甲 某首歌', { female: ['歌手甲'] }), 'female');
  assert.equal(hasMaleVoiceHint('A feat. 歌手丙', { male: ['歌手丙'] }), true);
  assert.equal(hasMaleVoiceHint('歌手甲 × 歌手乙', { male: ['歌手丙'] }), false);
});

test('默认声线名单为空：个人信息只来自品味档案', () => {
  assert.deepEqual(DEFAULT_FEMALE_VOICE_HINTS, []);
  assert.deepEqual(DEFAULT_MALE_VOICE_HINTS, []);
  assert.equal(detectVocalGender('某位歌手'), 'unknown');
  assert.equal(detectVocalGender('某位歌手', { female: ['某位歌手'] }), 'female');
  assert.equal(hasMaleVoiceHint('某位歌手'), false);
});

test('AI Cover 与合成音原曲分离；official 不会被 IA 规则误伤', () => {
  assert.equal(SYNTHETIC_VOICE_RE.test('official'), false);
  assert.equal(SYNTHETIC_VOICE_RE.test('ヴァンパイア / 初音ミク'), true);
  assert.equal(AI_COVER_RE.test('crossing field｜女性ボーカル Ver.｜AI Cover'), true);
  assert.equal(AI_COVER_RE.test('official'), false);
});
