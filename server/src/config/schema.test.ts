import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOOPBACK_HOSTS, isLoopbackHost, parsedConfigSchema } from './schema.js';

test('app.host：只接受回环地址，0.0.0.0 在配置校验阶段被拒绝', () => {
  for (const host of LOOPBACK_HOSTS) {
    const parsed = parsedConfigSchema.safeParse({ app: { host } });
    assert.equal(parsed.success, true, host);
    assert.equal(isLoopbackHost(host), true);
  }
  const rejected = parsedConfigSchema.safeParse({ app: { host: '0.0.0.0' } });
  assert.equal(rejected.success, false);
  assert.match(JSON.stringify(rejected.error?.issues), /回环地址/);
  assert.equal(isLoopbackHost('192.168.1.10'), false);
});

test('公开默认值：Jev/音频画像默认关闭，术曲偏好默认不强制翻唱', () => {
  const config = parsedConfigSchema.parse({});
  assert.equal(config.plugins.packages.length, 0);
  assert.equal(config.search.judge.mode, 'off');
  assert.equal(config.search.judge.base_url, '');
  assert.equal(config.search.version_filter.mode, 'off');
  assert.equal(config.agent.preferences.vocaloid_cover_only, false);
  assert.equal(config.agent.max_steps, 50);
  assert.equal(config.audio.analysis.enabled, false);
  assert.equal(config.lyrics.cross_source.enabled, true);
  assert.equal(config.local.lyrics_batch.cross_source, false);
});
