import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTurnOutcome, type TurnSignals } from './outcome.js';

function signals(overrides: Partial<TurnSignals> = {}): TurnSignals {
  return {
    aborted: false,
    streamFailed: false,
    pendingApproval: false,
    finishReason: 'stop',
    lastStepText: '回答',
    summaryAttempted: false,
    summaryText: '',
    ...overrides,
  };
}

test('classifyTurnOutcome：中止/流失败/审批挂起优先于 tool-calls', () => {
  assert.deepEqual(
    classifyTurnOutcome(signals({ aborted: true, finishReason: 'tool-calls' })),
    { status: 'aborted', needsSummary: false },
  );
  assert.deepEqual(
    classifyTurnOutcome(signals({ streamFailed: true, finishReason: 'tool-calls' })),
    { status: 'failed', needsSummary: false, error: 'Agent 流式输出失败' },
  );
  assert.deepEqual(
    classifyTurnOutcome(signals({ pendingApproval: true, finishReason: 'tool-calls' })),
    { status: 'waiting_approval', needsSummary: false },
  );
});

test('classifyTurnOutcome：tool-calls 用尽预算时先要求总结，不管前面是否有过程文本', () => {
  assert.deepEqual(
    classifyTurnOutcome(
      signals({ finishReason: 'tool-calls', lastStepText: '中间过程文本' }),
    ),
    { status: 'incomplete', needsSummary: true, error: 'max_steps_exhausted' },
  );
});

test('classifyTurnOutcome：总结有文本 -> completed；空文本/总结失败 -> incomplete 带原因', () => {
  assert.deepEqual(
    classifyTurnOutcome(
      signals({
        finishReason: 'tool-calls',
        summaryAttempted: true,
        summaryText: '基于已有结果的总结',
      }),
    ),
    { status: 'completed', needsSummary: false },
  );
  assert.deepEqual(
    classifyTurnOutcome(
      signals({ finishReason: 'tool-calls', summaryAttempted: true, summaryText: '   ' }),
    ),
    { status: 'incomplete', needsSummary: false, error: 'max_steps_exhausted' },
  );
  assert.deepEqual(
    classifyTurnOutcome(
      signals({
        finishReason: 'tool-calls',
        summaryAttempted: true,
        summaryText: '',
        summaryFailed: true,
      }),
    ),
    { status: 'incomplete', needsSummary: false, error: 'max_steps_summary_failed' },
  );
});

test('classifyTurnOutcome：普通 stop 必须有末步文本，否则 incomplete empty_response', () => {
  assert.deepEqual(classifyTurnOutcome(signals({ lastStepText: '最终回答' })), {
    status: 'completed',
    needsSummary: false,
  });
  assert.deepEqual(classifyTurnOutcome(signals({ lastStepText: '   ' })), {
    status: 'incomplete',
    needsSummary: false,
    error: 'empty_response',
  });
});
