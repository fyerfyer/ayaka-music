import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createImportUrlTool } from './import-url.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

async function run(deps: Parameters<typeof createImportUrlTool>[0], input: unknown) {
  const tool = createImportUrlTool(deps) as unknown as {
    execute: (inputData: unknown) => Promise<unknown>;
  };
  return tool.execute(input);
}

const item: MusicItem = { platform: 'netease-podcast', id: '1', title: '节目', artist: '频道' };

test('import_url：解析成功返回 platform 与精简条目', async () => {
  const out = (await run(
    { importFromUrl: async () => ({ platform: 'netease-podcast', items: [item] }) },
    { url: 'https://music.163.com/radio?id=1' },
  )) as { platform?: string; items: unknown[]; error?: string };
  assert.equal(out.platform, 'netease-podcast');
  assert.equal(out.items.length, 1);
  assert.equal(out.error, undefined);
});

test('import_url：null 归一为"没有插件能解析该链接"，抛错归一 error', async () => {
  const none = (await run({ importFromUrl: async () => null }, { url: 'https://example.com/x' })) as { error?: string };
  assert.equal(none.error, '没有插件能解析该链接');

  const boom = (await run(
    { importFromUrl: async () => { throw new Error('B 站接口 412'); } },
    { url: 'https://www.bilibili.com/video/BV1' },
  )) as { error?: string };
  assert.equal(boom.error, 'B 站接口 412');
});
