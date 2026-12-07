import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PluginManager } from './manager.js';
import type { MusicItem, MusicSourcePlugin } from '@ayaka-music-pipe/plugin-sdk';
import { configStore } from '../../config/index.js';

function plugin(
  platform: string,
  search: MusicSourcePlugin['search'],
  supportedSearchType?: MusicSourcePlugin['manifest']['supportedSearchType'],
): MusicSourcePlugin {
  return {
    manifest: { platform, version: '1.0.0', ...(supportedSearchType ? { supportedSearchType } : {}) },
    search,
  };
}

const item = (platform: string): MusicItem => ({
  platform,
  id: '1',
  title: '曲',
  artist: '歌手',
});

test('sourcePolicy：来自 manifest.alternativeSource，未声明时按普通音乐源', async () => {
  const manager = new PluginManager();
  await manager.load([
    {
      manifest: {
        platform: 'podcast',
        version: '1.0.0',
        displayName: '播客源',
        alternativeSource: { role: 'podcast', priority: 12 },
      },
      search: async () => ({ isEnd: true, data: [] }),
    },
    {
      manifest: { platform: 'plain', version: '1.0.0' },
      search: async () => ({ isEnd: true, data: [] }),
    },
  ]);
  const policy = manager.sourcePolicy();
  assert.deepEqual(policy.podcast, { role: 'podcast', priority: 12, displayName: '播客源' });
  assert.deepEqual(policy.plain, { role: 'music', priority: 0 });
});

test('searchPlatforms：按类型过滤，没有 supportedSearchType 时视为全支持', async () => {
  const manager = new PluginManager();
  await manager.load([
    plugin('music', async () => ({ isEnd: true, data: [] }), ['music']),
    plugin('podcast', async () => ({ isEnd: true, data: [] }), ['podcast']),
    plugin('any', async () => ({ isEnd: true, data: [] })),
  ]);
  assert.deepEqual(manager.searchPlatforms('music'), ['music', 'any']);
  assert.deepEqual(manager.searchPlatforms('podcast'), ['podcast', 'any']);
  assert.deepEqual(manager.searchPlatforms('music', ['any']), ['any']);
});

test('searchSource：成功返回 data，异常归一为 error 且不抛出', async () => {
  const manager = new PluginManager();
  await manager.load([
    plugin('ok', async () => ({ isEnd: true, data: [item('ok')] })),
    plugin('bad', async () => {
      throw new Error('上游 412');
    }),
  ]);
  const ok = await manager.searchSource('ok', 'q', 1, 'music');
  assert.equal(ok.status, 'ok');
  if (ok.status === 'ok') assert.equal(ok.result.data.length, 1);

  const bad = await manager.searchSource('bad', 'q', 1, 'music');
  assert.equal(bad.status, 'error');
  if (bad.status === 'error' || bad.status === 'timeout') assert.match(bad.error, /412/);
});

test('searchSource：不支持的平台返回 404（不会静默变成空结果）', async () => {
  const manager = new PluginManager();
  await assert.rejects(
    () => manager.searchSource('missing', 'q', 1, 'music'),
    /未知音源插件/,
  );
});

test('getAllWorks：实现的插件返回全部条目并暴露能力，未实现返回 404', async () => {
  const manager = new PluginManager();
  const all = [item('podcast'), { ...item('podcast'), id: '2' }];
  await manager.load([
    {
      manifest: { platform: 'podcast', version: '1.0.0' },
      search: async () => ({ isEnd: true, data: [] }),
      getAllWorks: async () => all,
    },
    plugin('plain', async () => ({ isEnd: true, data: [] })),
  ]);

  const artist = { platform: 'podcast', id: 'ch', name: '频道' };
  assert.deepEqual(await manager.getAllWorks(artist), all);
  assert.ok(
    manager
      .list()
      .plugins.find((entry) => entry.platform === 'podcast')!
      .capabilities.includes('getAllWorks'),
  );
  await assert.rejects(
    () => manager.getAllWorks({ platform: 'plain', id: 'ch', name: '频道' }),
    /不支持 getAllWorks/,
  );
});

test('register：configure 接收 sources.<platform>；失败记 loadErrors 且不登记', async () => {
  configStore.replaceFromText('sources:\n  demo:\n    foo: bar\n');
  try {
    const received: unknown[] = [];
    const ok: MusicSourcePlugin = {
      manifest: { platform: 'demo', version: '1.0.0' },
      configure: (config) => received.push(config),
      search: async () => ({ isEnd: true, data: [] }),
    };
    const manager = new PluginManager();
    await manager.load([ok]);
    assert.deepEqual(received, [{ foo: 'bar' }]);
    assert.equal(manager.list().plugins.length, 1);

    const bad: MusicSourcePlugin = {
      manifest: { platform: 'bad', version: '1.0.0' },
      configure: () => {
        throw new Error('bad source config');
      },
      search: async () => ({ isEnd: true, data: [] }),
    };
    const failing = new PluginManager();
    await failing.load([bad]);
    assert.equal(failing.list().plugins.length, 0);
    assert.equal(failing.list().loadErrors[0]?.message, 'bad source config');
  } finally {
    configStore.replaceFromText('');
  }
});

test('load：plugins.packages 支持 ESM/CJS/命名导出，单包失败只记 loadErrors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-plugin-'));
  try {
    const esmFile = path.join(dir, 'esm-plugin.mjs');
    fs.writeFileSync(
      esmFile,
      "export default { manifest: { platform: 'esm-pkg', version: '1.0.0' }, search: async () => ({ isEnd: true, data: [] }) };\n",
    );
    const cjsFile = path.join(dir, 'cjs-plugin.cjs');
    fs.writeFileSync(
      cjsFile,
      "module.exports = { manifest: { platform: 'cjs-pkg', version: '1.0.0' }, search: async () => ({ isEnd: true, data: [] }) };\n",
    );
    const namedFile = path.join(dir, 'named-plugin.mjs');
    fs.writeFileSync(
      namedFile,
      "export const plugin = { manifest: { platform: 'named-pkg', version: '1.0.0' }, search: async () => ({ isEnd: true, data: [] }) };\n",
    );
    const manager = new PluginManager({
      pluginConfig: () => ({
        dir: path.join(dir, 'user-plugins'),
        packages: [pathToFileURL(esmFile).href, pathToFileURL(cjsFile).href, pathToFileURL(namedFile).href, 'missing-pkg'],
      }),
    });
    await manager.load();
    assert.deepEqual(
      manager.list().plugins.map((entry) => entry.platform).sort(),
      ['cjs-pkg', 'esm-pkg', 'named-pkg'],
    );
    assert.equal(manager.list().loadErrors.length, 1);
    assert.match(manager.list().loadErrors[0]!.file, /missing-pkg/);
    assert.equal(manager.list().plugins.find((entry) => entry.platform === 'esm-pkg')?.source, 'package');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('load：用户目录扫描 .mjs/.cjs，缺少 manifest 的文件不影响其它插件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-user-plugin-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'ok.mjs'),
      "export default { manifest: { platform: 'user-mjs', version: '1.0.0' }, search: async () => ({ isEnd: true, data: [] }) };\n",
    );
    fs.writeFileSync(
      path.join(dir, 'ok.cjs'),
      "module.exports = { manifest: { platform: 'user-cjs', version: '1.0.0' }, search: async () => ({ isEnd: true, data: [] }) };\n",
    );
    fs.writeFileSync(path.join(dir, 'broken.mjs'), 'export default { nope: true };\n');
    const manager = new PluginManager({ pluginConfig: () => ({ dir, packages: [] }) });
    await manager.load();
    assert.deepEqual(
      manager.list().plugins.map((entry) => entry.platform).sort(),
      ['user-cjs', 'user-mjs'],
    );
    assert.equal(manager.list().plugins[0]?.source, 'user');
    assert.equal(manager.list().loadErrors.length, 1);
    assert.equal(manager.list().loadErrors[0]?.file, 'broken.mjs');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('list/health：暴露 configSchema，health 声明可选且失败隔离', async () => {
  const healthy: MusicSourcePlugin & {
    health: () => Promise<{ ok: boolean; detail?: string }>;
  } = {
    manifest: {
      platform: 'healthy',
      version: '1.0.0',
      displayName: '健康源',
      configSchema: [{ key: 'token', label: 'Token', type: 'password' }],
    },
    search: async () => ({ isEnd: true, data: [] }),
    health: async () => ({ ok: true, message: 'up' }),
  };
  const unhealthy: MusicSourcePlugin & {
    health: () => Promise<{ ok: boolean; detail?: string }>;
  } = {
    manifest: { platform: 'unhealthy', version: '1.0.0' },
    search: async () => ({ isEnd: true, data: [] }),
    health: async () => {
      throw new Error('upstream down');
    },
  };
  const plain = plugin('plain', async () => ({ isEnd: true, data: [] }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-health-plugin-'));
  const manager = new PluginManager({ pluginConfig: () => ({ dir, packages: [] }) });
  await manager.load([healthy, unhealthy, plain]);
  const info = manager.list().plugins.find((entry) => entry.platform === 'healthy');
  assert.equal(info?.displayName, '健康源');
  assert.deepEqual(info?.configSchema, [{ key: 'token', label: 'Token', type: 'password' }]);

  const health = await manager.health();
  assert.equal(health.find((entry) => entry.platform === 'healthy')?.status, 'ok');
  const down = health.find((entry) => entry.platform === 'unhealthy');
  assert.equal(down?.status, 'unavailable');
  assert.match(down?.health?.message ?? '', /upstream down/);
  assert.equal(health.find((entry) => entry.platform === 'plain')?.status, 'ok');
  fs.rmSync(dir, { recursive: true, force: true });
});
