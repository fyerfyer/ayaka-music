import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigStore } from './store.js';
import {
  ConfigFileError,
  REPO_ROOT,
  loadConfigFile,
  writeFileAtomicSync,
} from './loader.js';
import { ConfigValidationError } from './catalog.js';

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-config-'));
}

function writeConfig(dir: string, text: string): string {
  const file = path.join(dir, 'ayaka.yaml');
  fs.writeFileSync(file, text);
  return file;
}

test('example：config/ayaka.example.yaml 能通过自身 schema 校验', () => {
  const example = path.join(REPO_ROOT, 'config', 'ayaka.example.yaml');
  const loaded = loadConfigFile({ configPath: example, createIfMissing: false, env: {} });
  assert.equal(loaded.config.app.port, 8741);
  assert.equal(loaded.config.agent.skills.dirs[0], path.join(REPO_ROOT, 'assets', 'skills'));
  assert.deepEqual(loaded.config.plugins.packages, [
    '@ayaka-music-pipe/plugin-rss',
    '@ayaka-music-pipe/plugin-radio-browser',
  ]);
  assert.deepEqual(loaded.config.sources.rss, {});
  assert.equal(loaded.config.agent.webfetch.provider, 'local');
  assert.equal(loaded.config.agent.webfetch.apiKey, '');
});

test('首次生成：只有注释头 + 0600', () => {
  const dir = tmpDir();
  const configPath = path.join(dir, 'ayaka.yaml');
  const loaded = loadConfigFile({ configPath, env: {} });
  assert.equal(loaded.created, true);
  const text = fs.readFileSync(configPath, 'utf8');
  assert.match(text, /唯一运行时配置源/);
  assert.doesNotMatch(text, /^app:/m);
  assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
});

test('路径：相对配置文件目录解析，~ 展开', () => {
  const dir = tmpDir();
  const configPath = writeConfig(
    dir,
    [
      'downloads:',
      '  dir: ./music',
      'agent:',
      '  skills:',
      '    dirs:',
      '      - ./skills',
      '      - ~/ayaka-skills',
    ].join('\n'),
  );
  const loaded = loadConfigFile({ configPath, createIfMissing: false, env: {} });
  assert.equal(loaded.config.downloads.dir, path.join(dir, 'music'));
  assert.equal(loaded.config.agent.skills.dirs[0], path.join(dir, 'skills'));
  assert.equal(
    loaded.config.agent.skills.dirs[1],
    path.join(os.homedir(), 'ayaka-skills'),
  );
});

test('校验：非法 YAML / 未知 key / 非法枚举均报错', () => {
  const dir = tmpDir();
  assert.throws(
    () => loadConfigFile({ configPath: writeConfig(dir, 'ai: [unclosed'), createIfMissing: false, env: {} }),
    ConfigFileError,
  );
  assert.throws(
    () => loadConfigFile({ configPath: writeConfig(dir, 'nope: 1'), createIfMissing: false, env: {} }),
    /nope/,
  );
  assert.throws(
    () =>
      loadConfigFile({
        configPath: writeConfig(dir, 'desktop_lyrics:\n  mode: other\n'),
        createIfMissing: false,
        env: {},
      }),
    /desktop_lyrics\.mode/,
  );
});

test('applySettings：注释保留、${ENV} 不内联、原子替换', () => {
  const dir = tmpDir();
  const configPath = writeConfig(
    dir,
    [
      '# top comment',
      'ai:',
      '  # keep this',
      '  api_key: ${TEST_KEY}',
      'downloads:',
      '  concurrency: 2',
    ].join('\n'),
  );
  const store = new ConfigStore(
    loadConfigFile({ configPath, createIfMissing: false, env: { TEST_KEY: 'sk-test' } }),
  );
  store.applySettings({ 'downloads.concurrency': '3' }, { TEST_KEY: 'sk-test' });
  const text = fs.readFileSync(configPath, 'utf8');
  assert.match(text, /# top comment/);
  assert.match(text, /# keep this/);
  assert.match(text, /\$\{TEST_KEY\}/);
  assert.doesNotMatch(text, /sk-test/);
  assert.equal(store.getFlat('downloads.concurrency'), '3');
});

test('applySettings：非法值不落盘；空串/默认值删除覆盖', () => {
  const dir = tmpDir();
  const configPath = writeConfig(
    dir,
    ['downloads:', '  concurrency: 5', 'ai:', '  model: custom'].join('\n'),
  );
  const store = new ConfigStore(
    loadConfigFile({ configPath, createIfMissing: false, env: {} }),
  );
  const before = fs.readFileSync(configPath, 'utf8');
  assert.throws(
    () => store.applySettings({ 'downloads.concurrency': '0' }, {}),
    ConfigValidationError,
  );
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);

  store.applySettings({ 'downloads.concurrency': '' }, {});
  assert.doesNotMatch(fs.readFileSync(configPath, 'utf8'), /concurrency/);
  assert.equal(store.getFlat('downloads.concurrency'), '2');

  store.applySettings({ 'ai.model': 'default' }, {});
  assert.doesNotMatch(fs.readFileSync(configPath, 'utf8'), /model/);
});

test('applySettings：字面量里的 ${...} / $ 被转义，重载后保持原值', () => {
  const dir = tmpDir();
  const configPath = writeConfig(dir, '# config\n');
  const store = new ConfigStore(
    loadConfigFile({ configPath, createIfMissing: false, env: {} }),
  );
  store.applySettings({ 'ai.model': 'a$b${c}' }, {});
  assert.equal(store.getFlat('ai.model'), 'a$b${c}');
  assert.match(fs.readFileSync(configPath, 'utf8'), /a\$\$b\$\$\{c\}/);
});

test('applySettings：API Key 写入后 secretMeta 立刻变为已配置，清空可删除覆盖', () => {
  const dir = tmpDir();
  const configPath = writeConfig(dir, '# config\n');
  const store = new ConfigStore(
    loadConfigFile({ configPath, createIfMissing: false, env: {} }),
  );
  store.applySettings({ 'ai.api_key': 'sk-local-test' }, {});
  assert.equal(store.getFlat('ai.api_key'), 'sk-local-test');
  assert.deepEqual(store.getSecretMeta('ai.api_key'), { configured: true, env: [] });
  assert.match(fs.readFileSync(configPath, 'utf8'), /sk-local-test/);
  store.applySettings({ 'ai.api_key': '' }, {});
  assert.equal(store.getFlat('ai.api_key'), '');
  assert.deepEqual(store.getSecretMeta('ai.api_key'), { configured: false, env: [] });
  assert.doesNotMatch(fs.readFileSync(configPath, 'utf8'), /sk-local-test/);
});

test('secretMeta / getSourceConfig', () => {
  const dir = tmpDir();
  const configPath = writeConfig(
    dir,
    [
      'ai:',
      '  api_key: ${TEST_KEY}',
      'sources:',
      '  demo:',
      '    foo: bar',
    ].join('\n'),
  );
  const store = new ConfigStore(
    loadConfigFile({ configPath, createIfMissing: false, env: { TEST_KEY: 'sk-test' } }),
  );
  assert.deepEqual(store.getSecretMeta('ai.api_key'), {
    configured: true,
    env: ['TEST_KEY'],
  });
  assert.deepEqual(store.getSourceConfig('demo'), { foo: 'bar' });
  assert.equal(store.getSourceConfig('missing'), null);
});

test('writeFileAtomicSync：写入内容且不留临时文件', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'x.yaml');
  writeFileAtomicSync(file, 'a: 1\n');
  assert.equal(fs.readFileSync(file, 'utf8'), 'a: 1\n');
  assert.deepEqual(fs.readdirSync(dir), ['x.yaml']);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
