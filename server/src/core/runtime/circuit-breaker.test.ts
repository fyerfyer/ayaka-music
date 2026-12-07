import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourceCircuitBreaker } from './circuit-breaker.js';

test('circuit breaker：连续失败后 open，冷却后 half-open 只放一个探测', () => {
  let now = 1_000;
  const breaker = new SourceCircuitBreaker({
    failureThreshold: 2,
    cooldownMs: 100,
    now: () => now,
  });
  assert.equal(breaker.canRequest('p'), true);
  breaker.recordFailure('p', 'timeout');
  assert.equal(breaker.canRequest('p'), true);
  breaker.recordFailure('p', 'timeout');
  assert.equal(breaker.canRequest('p'), false);
  assert.equal(breaker.snapshot('p').state, 'open');

  now += 101;
  assert.equal(breaker.snapshot('p').state, 'half-open');
  assert.equal(breaker.canRequest('p'), true);
  assert.equal(breaker.canRequest('p'), false); // 探测进行中，不再放第二个
  breaker.recordSuccess('p');
  assert.equal(breaker.canRequest('p'), true);
  assert.equal(breaker.snapshot('p').state, 'closed');
});

test('circuit breaker：half-open 探测被取消后 releaseProbe 允许下一次探测', () => {
  let now = 1_000;
  const breaker = new SourceCircuitBreaker({
    failureThreshold: 1,
    cooldownMs: 100,
    now: () => now,
  });
  breaker.recordFailure('p', 'timeout');
  assert.equal(breaker.canRequest('p'), false);
  now += 101;
  assert.equal(breaker.canRequest('p'), true);
  assert.equal(breaker.canRequest('p'), false, '探测名额被占用');
  breaker.releaseProbe('p');
  assert.equal(breaker.canRequest('p'), true, '取消后名额应释放');
  assert.equal(breaker.snapshot('p').state, 'half-open');
});
