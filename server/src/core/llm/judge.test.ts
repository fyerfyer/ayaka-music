import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateJev, resetJudgeCircuit } from './judge.js';
import type { JevEvaluator } from './jev.js';

test('judge circuit：连续失败后短路，不再等待上游', async () => {
  const circuitKey = 'test-endpoint';
  resetJudgeCircuit(circuitKey);
  let calls = 0;
  const failing: JevEvaluator = {
    circuitKey,
    async evaluate() {
      calls += 1;
      throw new Error('upstream down');
    },
  };

  await assert.rejects(evaluateJev(failing, 'state', {}));
  await assert.rejects(evaluateJev(failing, 'state', {}));
  await assert.rejects(evaluateJev(failing, 'state', {}), /circuit open/);
  assert.equal(calls, 2);

  resetJudgeCircuit(circuitKey);
});
