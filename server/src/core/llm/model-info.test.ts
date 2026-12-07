import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModelInfoCache, parseModelContextWindow } from './model-info.js';

test('parseModelContextWindow：解析常见上下文字段', () => {
  assert.equal(
    parseModelContextWindow({ data: [{ id: 'm', context_length: 128_000 }] }, 'm'),
    128_000,
  );
  assert.equal(
    parseModelContextWindow([{ id: 'm', max_model_len: 32_000 }], 'm'),
    32_000,
  );
  assert.equal(
    parseModelContextWindow({ data: [{ id: 'm', top_provider: { context_length: 64_000 } }] }, 'm'),
    64_000,
  );
  assert.equal(parseModelContextWindow({ data: [{ id: 'm' }] }, 'm'), null);
  assert.equal(parseModelContextWindow({ data: [{ id: 'other', context_length: 8_000 }] }, 'm'), null);
});

test('ModelInfoCache：成功结果缓存，null 也负缓存', async () => {
  let calls = 0;
  const cache = new ModelInfoCache(
    (async () => {
      calls += 1;
      return new Response(JSON.stringify({ data: [{ id: 'm', context_length: 128_000 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch,
    () => 1_000,
    10_000,
  );
  const config = { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' };
  assert.equal(await cache.contextWindow(config), 128_000);
  assert.equal(await cache.contextWindow(config), 128_000);
  assert.equal(calls, 1);
});

test('ModelInfoCache：请求失败/404 降级 null，不影响调用方', async () => {
  const cache = new ModelInfoCache(
    (async () => new Response('not found', { status: 404 })) as typeof fetch,
    () => 1_000,
    10_000,
  );
  assert.equal(
    await cache.contextWindow({ baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' }),
    null,
  );
});
