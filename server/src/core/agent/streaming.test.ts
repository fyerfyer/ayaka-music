import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryResumableStreams, wrapResumable, resumeStream, resumeStatus } from './streaming.js';

function response(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
  return new Response(body);
}

test('resumable port：wrap 后可按 streamId 续传并读到最终字节', async () => {
  const port = createMemoryResumableStreams({ maxStreams: 4 });
  const wrapped = await wrapResumable('s1', response(['a', 'b']), port);
  assert.equal(wrapped.headers.get('x-resumable-stream-id'), 's1');
  const text = await new Response(wrapped.body).text();
  assert.equal(text, 'ab');
  // 完成态不重放（service 路由据此返回 204）。
  assert.equal(await resumeStatus('s1', port), 'done');
  assert.equal(await resumeStream('missing', port), null);
});

test('resumable port：miss 返回 missing', async () => {
  const port = createMemoryResumableStreams();
  assert.equal(await resumeStatus('missing', port), 'missing');
});
