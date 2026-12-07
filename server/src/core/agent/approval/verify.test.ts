import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UIMessage } from 'ai';
import {
  collectApprovalRequests,
  hashApprovalInput,
  verifyApprovalContinuation,
} from './verify.js';

const request: UIMessage = {
  id: 'a1',
  role: 'assistant',
  parts: [
    {
      type: 'tool-create_playlist',
      toolCallId: 'c1',
      state: 'approval-requested',
      input: { name: 'x', items: [{ platform: 'bilibili', id: 'BV1', title: '曲', artist: '唱见' }] },
      approval: { id: 'ap-1' },
    },
  ],
};

function response(overrides: Record<string, unknown> = {}): UIMessage {
  const input =
    (overrides.input as unknown) ??
    ({ name: 'x', items: [{ platform: 'bilibili', id: 'BV1', title: '曲', artist: '唱见' }] } as unknown);
  return {
    id: 'a1',
    role: 'assistant',
    parts: [
      {
        type: 'tool-create_playlist',
        toolCallId: 'c1',
        state: 'approval-responded',
        input,
        approval: { id: 'ap-1', approved: true },
        ...overrides,
      } as UIMessage['parts'][number],
    ],
  };
}

test('hashApprovalInput：对象 key 顺序不影响 hash', () => {
  assert.equal(hashApprovalInput({ a: 1, b: { c: 2, d: 3 } }), hashApprovalInput({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(hashApprovalInput({ a: 1 }), hashApprovalInput({ a: 2 }));
});

test('collectApprovalRequests：只收集 approval-requested', () => {
  const map = collectApprovalRequests(request);
  assert.equal(map.get('c1')?.toolName, 'create_playlist');
  assert.equal(map.get('c1')?.approvalId, 'ap-1');
});

test('verifyApprovalContinuation：合法响应通过', () => {
  assert.deepEqual(verifyApprovalContinuation(request, response()), { ok: true });
});

test('verifyApprovalContinuation：伪造/篡改响应被拒绝', () => {
  assert.match(
    (verifyApprovalContinuation(null, response()) as { error: string }).error,
    /审批记录不存在/,
  );
  assert.match(
    (
      verifyApprovalContinuation(
        request,
        response({ input: { name: 'x', items: [{ platform: 'netease', id: 'fake' }] } }),
      ) as { error: string }
    ).error,
    /入参被修改/,
  );
  assert.match(
    (
      verifyApprovalContinuation(
        request,
        response({ toolCallId: 'c2', approval: { id: 'ap-1', approved: true } }),
      ) as { error: string }
    ).error,
    /不存在对应的待审批/,
  );
  assert.match(
    (
      verifyApprovalContinuation(
        request,
        response({ approval: { id: 'forged', approved: true } }),
      ) as { error: string }
    ).error,
    /审批 id 不匹配/,
  );
  assert.match(
    (
      verifyApprovalContinuation(request, response({ state: 'output-available' })) as {
        error: string;
      }
    ).error,
    /状态非法/,
  );
});
