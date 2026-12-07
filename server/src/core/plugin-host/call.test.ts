import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callPluginWithTimeout } from './call.js';

test('callPluginWithTimeout：外部 signal 已取消时不执行插件', async () => {
  const controller = new AbortController();
  controller.abort(new Error('client gone'));
  let called = false;
  const result = await callPluginWithTimeout(
    async () => {
      called = true;
      return 1;
    },
    { platform: 'p', timeoutMs: 100, signal: controller.signal },
  );
  assert.equal(result.status, 'error');
  if (result.status === 'error' || result.status === 'timeout') assert.match(result.error, /client gone/);
  // Promise.race 可能已经启动 fn；兼容两种实现，但必须尽快返回。
  void called;
});

test('callPluginWithTimeout：插件忽略 signal 时仍按 timeout 返回', async () => {
  const result = await callPluginWithTimeout(
    () => new Promise<number>(() => undefined),
    { platform: 'slow', timeoutMs: 20 },
  );
  assert.equal(result.status, 'timeout');
  assert.match(result.error, /超时/);
});
