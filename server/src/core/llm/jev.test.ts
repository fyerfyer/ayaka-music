import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_TIMEOUT_MS,
  JevClient,
  parseJevResponse,
  resolveJevConfig,
} from './jev.js';

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}/evaluate`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('resolveJevConfig：缺 key 返回 null', () => {
  assert.equal(resolveJevConfig({ apiKey: '' }), null);
  assert.equal(resolveJevConfig({ apiKey: '  ' }), null);
});

test('resolveJevConfig：缺 baseUrl 返回 null（不内置厂商端点）', () => {
  assert.equal(resolveJevConfig({ apiKey: 'k' }), null);
  assert.equal(resolveJevConfig({ apiKey: 'k', baseUrl: '  ' }), null);
  assert.deepEqual(resolveJevConfig({ apiKey: 'k', baseUrl: 'https://example.com/evaluate' }), {
    baseUrl: 'https://example.com/evaluate',
    apiKey: 'k',
    model: DEFAULT_JEV_MODEL,
    timeoutMs: DEFAULT_JEV_TIMEOUT_MS,
  });
});

test('resolveJevConfig：端点/模型/超时可覆盖，非法超时回退默认', () => {
  const cfg = resolveJevConfig({
    apiKey: 'k',
    baseUrl: 'https://example.com/v1/evaluate',
    model: 'jev-next',
    timeoutMs: 5000,
  });
  assert.equal(cfg?.baseUrl, 'https://example.com/v1/evaluate');
  assert.equal(cfg?.model, 'jev-next');
  assert.equal(cfg?.timeoutMs, 5000);
  assert.equal(resolveJevConfig({ apiKey: 'k', baseUrl: 'https://example.com/evaluate', timeoutMs: -1 })?.timeoutMs, DEFAULT_JEV_TIMEOUT_MS);
  assert.equal(resolveJevConfig({ apiKey: 'k', baseUrl: 'https://example.com/evaluate', timeoutMs: 1.5 })?.timeoutMs, DEFAULT_JEV_TIMEOUT_MS);
});

test('parseJevResponse：解析 answers/model/usage', () => {
  const out = parseJevResponse(JSON.stringify({
    answers: { q: { type: 'boolean', probability: 0.98 } },
    model: 'jev-1.14.0',
    usage: { input_tokens: 10, output_tokens: 2 },
  }));
  assert.deepEqual(out.answers, { q: { type: 'boolean', probability: 0.98 } });
  assert.equal(out.model, 'jev-1.14.0');
  assert.deepEqual(out.usage, { input_tokens: 10, output_tokens: 2 });
});

test('parseJevResponse：错误体与非法 JSON 均抛错', () => {
  assert.throws(() => parseJevResponse(JSON.stringify({ error: { message: 'model_not_found' } })), /model_not_found/);
  assert.throws(() => parseJevResponse('not json'), /响应解析失败/);
});

test('JevClient：请求体走 stdin，成功解析；错误信息不泄漏 API Key', async () => {
  let received = '';
  await withServer(
    (req, res) => {
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => {
        received += chunk;
      });
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          answers: { q: { type: 'boolean', probability: 0.9 } },
          model: 'jev-test',
        }));
      });
    },
    async (baseUrl) => {
      const client = new JevClient({
        baseUrl,
        apiKey: 'super-secret-key',
        model: 'jev-test',
        timeoutMs: 5000,
      });
      const result = await client.evaluate('state', {
        q: { type: 'boolean', instructions: 'answer true' },
      });
      assert.equal(result.answers.q?.type, 'boolean');
      assert.match(received, /"state":"state"/);
    },
  );
});

test('JevClient：预算取消会杀掉请求，错误不含 Bearer Key', async () => {
  await withServer(
    (_req, res) => {
      // 故意挂起，验证 signal 中止而不是等满 timeout
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      }, 2000);
    },
    async (baseUrl) => {
      const client = new JevClient({
        baseUrl,
        apiKey: 'super-secret-key',
        model: 'jev-test',
        timeoutMs: 5000,
      });
      const controller = new AbortController();
      const pending = client.evaluate(
        'state',
        { q: { type: 'boolean', instructions: 'answer true' } },
        { signal: controller.signal },
      );
      controller.abort();
      await assert.rejects(pending, (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        assert.match(message, /取消/);
        assert.doesNotMatch(message, /super-secret-key/);
        return true;
      });
    },
  );
});
