import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConfigValidationError,
  SETTING_DEFS,
  SETTING_GROUPS,
  getSettingDefaultValue,
  getSettingDef,
  parseSettingValue,
} from './catalog.js';

function def(key: string) {
  const value = getSettingDef(key);
  assert.ok(value, `missing setting def: ${key}`);
  return value;
}

test('settings catalog：字段 key 就是 YAML 路径，未知 key 返回 null', () => {
  assert.ok(getSettingDef('downloads.dir'));
  assert.ok(getSettingDef('search.judge.api_key'));
  assert.ok(getSettingDef('lyrics.lrcapi.enabled'));
  assert.equal(getSettingDef('download.dir'), null);
  assert.equal(getSettingDef('missing'), null);
});

test('settings catalog：布局引用的字段都存在，且每个字段只出现一次', () => {
  const all = new Set<string>();
  for (const group of SETTING_GROUPS) {
    for (const section of group.sections) {
      for (const key of section.fields) {
        assert.ok(getSettingDef(key), `unknown field ${key}`);
        assert.ok(!all.has(key), `duplicated field ${key}`);
        all.add(key);
      }
    }
  }
  for (const field of SETTING_DEFS) assert.ok(all.has(field.key), `unplaced field ${field.key}`);
});

test('settings catalog：默认值可从 schema 默认配置读取', () => {
  assert.equal(getSettingDefaultValue('downloads.concurrency'), '2');
  assert.equal(getSettingDefaultValue('desktop_lyrics.enabled'), 'false');
  assert.equal(getSettingDefaultValue('lyrics.match.identity'), 'llm');
  assert.equal(getSettingDefaultValue('nope'), '');
});

test('parseSettingValue：空串 = reset，字符串/路径原样', () => {
  assert.deepEqual(parseSettingValue(def('ai.model'), ''), { reset: true });
  assert.deepEqual(parseSettingValue(def('downloads.dir'), './music'), {
    reset: false,
    value: './music',
  });
});

test('parseSettingValue：bool / enum / int 校验', () => {
  assert.deepEqual(parseSettingValue(def('desktop_lyrics.enabled'), 'true'), {
    reset: false,
    value: true,
  });
  assert.throws(
    () => parseSettingValue(def('desktop_lyrics.enabled'), 'yes'),
    ConfigValidationError,
  );
  assert.deepEqual(parseSettingValue(def('desktop_lyrics.mode'), 'original'), {
    reset: false,
    value: 'original',
  });
  assert.throws(() => parseSettingValue(def('desktop_lyrics.mode'), 'other'));
  assert.deepEqual(parseSettingValue(def('downloads.concurrency'), '3'), {
    reset: false,
    value: 3,
  });
  assert.throws(() => parseSettingValue(def('downloads.concurrency'), '0'));
  assert.throws(() => parseSettingValue(def('downloads.concurrency'), '17'));
  assert.throws(() => parseSettingValue(def('downloads.concurrency'), '2.5'));
});

test('parseSettingValue：0 作为合法的“自动/不限”值', () => {
  assert.deepEqual(parseSettingValue(def('agent.context.budget_tokens'), '0'), {
    reset: false,
    value: 0,
  });
  assert.deepEqual(parseSettingValue(def('agent.context.window_tokens'), '0'), {
    reset: false,
    value: 0,
  });
  assert.throws(() => parseSettingValue(def('agent.context.budget_tokens'), '1000'));
  assert.equal(
    (parseSettingValue(def('agent.context.budget_tokens'), '24000') as { value: number }).value,
    24_000,
  );
});

test('settings catalog：web 搜索 provider 支持 tavily / tinyfish', () => {
  const field = def('agent.websearch.provider');
  assert.deepEqual(
    field.options?.map((option) => option.value),
    ['tavily', 'tinyfish'],
  );
  assert.equal(getSettingDefaultValue('agent.websearch.provider'), 'tavily');
});

test('settings catalog：web_fetch provider 支持 local / auto / tinyfish，api_key 测试按钮为 webfetch', () => {
  const field = def('agent.webfetch.provider');
  assert.deepEqual(
    field.options?.map((option) => option.value),
    ['local', 'auto', 'tinyfish'],
  );
  assert.equal(getSettingDefaultValue('agent.webfetch.provider'), 'local');
  const key = def('agent.webfetch.api_key');
  assert.equal(key.secret, true);
  assert.equal(key.test, 'webfetch');
  assert.equal(getSettingDefaultValue('agent.webfetch.api_key'), '');
});
