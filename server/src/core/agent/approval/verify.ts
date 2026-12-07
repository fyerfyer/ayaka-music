/**
 * 审批续跑校验：客户端回传的 approval-responded 必须能对上是服务端曾经发出的
 * approval-requested（同一个 assistant 消息 / toolCallId / 工具名 / 入参 hash）。
 *
 * 只依赖 UI 消息行，不信任请求体里的“已审批”标记；伪造的审批在进入模型前拒绝。
 */
import { createHash } from 'node:crypto';
import type { UIMessage } from 'ai';

interface ToolPartLike {
  type: string;
  toolCallId?: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  approval?: { id?: string; approved?: boolean; reason?: string };
}

export interface ApprovalRequestRecord {
  toolCallId: string;
  toolName: string;
  inputHash: string;
  approvalId?: string;
}

export type ApprovalVerification = { ok: true } | { ok: false; error: string };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
}

/** 稳定 JSON hash（对象 key 排序），用于比较审批输入是否被篡改。 */
export function hashApprovalInput(input: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(canonical(input));
  } catch {
    text = String(input);
  }
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

export function isToolPart(part: UIMessage['parts'][number]): part is UIMessage['parts'][number] & ToolPartLike {
  const type = (part as { type?: unknown }).type;
  return typeof type === 'string' && (type.startsWith('tool-') || type === 'dynamic-tool');
}

export function toolNameOf(part: ToolPartLike): string {
  if (typeof part.toolName === 'string' && part.toolName) return part.toolName;
  return part.type.replace(/^tool-/, '');
}

/** 收集服务端已落库的审批请求（按 toolCallId）。 */
export function collectApprovalRequests(
  message: UIMessage | null | undefined,
): Map<string, ApprovalRequestRecord> {
  const out = new Map<string, ApprovalRequestRecord>();
  if (!message) return out;
  for (const part of message.parts) {
    if (!isToolPart(part)) continue;
    if (part.state !== 'approval-requested') continue;
    if (!part.toolCallId) continue;
    out.set(part.toolCallId, {
      toolCallId: part.toolCallId,
      toolName: toolNameOf(part),
      inputHash: hashApprovalInput(part.input),
      ...(part.approval?.id ? { approvalId: part.approval.id } : {}),
    });
  }
  return out;
}

/** 校验整条 approval-responded assistant 消息；任何一项对不上都拒绝。 */
export function verifyApprovalContinuation(
  stored: UIMessage | null | undefined,
  incoming: UIMessage,
): ApprovalVerification {
  if (!stored) {
    return { ok: false, error: '审批记录不存在：服务端没有这条待审批消息，请重新发起操作' };
  }
  if (stored.role !== 'assistant' || incoming.role !== 'assistant') {
    return { ok: false, error: '审批续跑消息必须是 assistant 消息' };
  }
  const requests = collectApprovalRequests(stored);
  let checked = 0;
  for (const part of incoming.parts) {
    if (!isToolPart(part)) continue;
    if (part.approval?.approved === undefined) continue;
    if (part.state !== 'approval-responded') {
      return {
        ok: false,
        error: `审批响应状态非法: ${part.toolCallId ?? '(missing)'}（应为 approval-responded）`,
      };
    }
    checked += 1;
    const toolCallId = part.toolCallId;
    if (!toolCallId) {
      return { ok: false, error: '审批响应缺少 toolCallId' };
    }
    const request = requests.get(toolCallId);
    if (!request) {
      return {
        ok: false,
        error: `审批响应不存在对应的待审批工具调用: ${toolCallId}`,
      };
    }
    if (toolNameOf(part) !== request.toolName) {
      return {
        ok: false,
        error: `审批工具名不匹配: ${toolCallId}（请求 ${request.toolName}，响应 ${toolNameOf(part)}）`,
      };
    }
    if (hashApprovalInput(part.input) !== request.inputHash) {
      return { ok: false, error: `审批入参被修改，已拒绝: ${toolCallId}` };
    }
    if (request.approvalId && part.approval.id && request.approvalId !== part.approval.id) {
      return { ok: false, error: `审批 id 不匹配: ${toolCallId}` };
    }
  }
  if (checked === 0) {
    return { ok: false, error: '审批续跑消息没有 approval-responded 部件' };
  }
  return { ok: true };
}
