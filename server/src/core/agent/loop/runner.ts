/**
 * 单轮 Agent 循环执行器：驱动 AI SDK ToolLoopAgent、跟踪最后一步文本，
 * 步数上限停在工具调用时强制补一轮 toolChoice:'none' 收尾总结，返回显式 TurnOutcome。
 * 不负责线程/HTTP/持久化（由 AgentService 处理）。
 */
import { randomUUID } from 'node:crypto';
import {
  toUIMessageStream,
  type FinishReason,
  type LanguageModel,
  type ModelMessage,
  type ToolInputRefinement,
  type ToolSet,
  type UIMessage,
  type UIMessageStreamWriter,
} from 'ai';
import type { AgentToolApproval } from '../approval/policy.js';
import { errMessage } from '../../errors.js';
import { getLogger } from '../../logging.js';
import { buildAgent, type AgentRuntimeCallbacks } from '../runtime/ai-sdk.js';
import type { LoopContextManager } from '../context/compactor.js';
import { classifyTurnOutcome, type TurnOutcome } from './outcome.js';

const log = getLogger('agent-loop');

const SUMMARY_INSTRUCTION =
  '本轮步数预算已用尽。不要再调用任何工具；请基于已经获得的工具结果，用简洁的中文给出最终回答：' +
  '说明已确认的内容、仍缺失或未验证的部分，以及可执行的下一步（如需要）。不要编造未出现在工具结果中的条目。';

export interface AgentTurnInput {
  model: LanguageModel;
  instructions: string;
  tools: ToolSet;
  maxSteps: number;
  contextManager?: LoopContextManager;
  toolApproval?: AgentToolApproval;
  refineToolInput?: ToolInputRefinement<ToolSet>;
  toolApprovalSecret?: string | Uint8Array;
  callbacks: AgentRuntimeCallbacks;
  abortSignal: AbortSignal;
  modelMessages: ModelMessage[];
  originalMessages: UIMessage[];
  messageMetadata: () => Record<string, unknown>;
  writer: Pick<UIMessageStreamWriter, 'write'>;
}

export interface AgentTurnResult {
  finishReason: FinishReason | null;
  outcome: TurnOutcome;
  responseMessageId?: string;
}

function instrumentCallbacks(
  base: AgentRuntimeCallbacks,
  captureText: (stepText: string) => void,
  captureUsage: (inputTokens: number | null) => void,
): AgentRuntimeCallbacks {
  return {
    ...base,
    onStepEnd: (step) => {
      captureText(step.text ?? '');
      const usage = (step as { usage?: { inputTokens?: number | null } }).usage;
      const inputTokens = usage?.inputTokens;
      captureUsage(
        typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens >= 0
          ? Math.floor(inputTokens)
          : null,
      );
      return base.onStepEnd?.(step);
    },
  };
}

export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  let lastStepText = '';
  let lastStepInputTokens: number | null = null;
  let sawApproval = false;
  let responseMessageId: string | undefined;
  let primaryStreamFailed = false;
  let sawAbortChunk = false;

  const resultId = () =>
    responseMessageId ? { responseMessageId } : {};

  const agent = buildAgent({
    model: input.model,
    instructions: input.instructions,
    tools: input.tools,
    maxSteps: input.maxSteps,
    ...(input.contextManager ? { prepareStep: input.contextManager.prepareStep } : {}),
    ...(input.toolApproval ? { toolApproval: input.toolApproval } : {}),
    ...(input.refineToolInput ? { refineToolInput: input.refineToolInput } : {}),
    ...(input.toolApprovalSecret ? { toolApprovalSecret: input.toolApprovalSecret } : {}),
    callbacks: instrumentCallbacks(
      input.callbacks,
      (stepText) => {
        lastStepText = stepText.trim();
      },
      (inputTokens) => {
        if (inputTokens !== null) lastStepInputTokens = inputTokens;
      },
    ),
  });
  let finishReason: FinishReason | null = null;
  let responseMessages: ModelMessage[] = [];
  try {
    const agentStream = await agent.stream({
      messages: input.modelMessages,
      abortSignal: input.abortSignal,
    });
    const first = toUIMessageStream({
      stream: agentStream.stream,
      tools: input.tools,
      originalMessages: input.originalMessages,
      sendStart: true,
      sendFinish: false,
      messageMetadata: input.messageMetadata,
      onError: (err: unknown) => errMessage(err),
    });
    const reader = first.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === 'start' && 'messageId' in value && value.messageId) {
        responseMessageId = value.messageId;
      }
      if (value.type === 'tool-approval-request') sawApproval = true;
      if (value.type === 'abort') sawAbortChunk = true;
      if (value.type === 'error') primaryStreamFailed = true;
      input.writer.write(value);
    }
    finishReason = (await agentStream.finishReason) ?? null;
    responseMessages = await agentStream.responseMessages;
  } catch (err) {
    if (input.abortSignal.aborted) {
      input.writer.write({ type: 'abort' });
      return {
        finishReason: null,
        outcome: { status: 'aborted', needsSummary: false },
        ...resultId(),
      };
    }
    log.warn({ err }, 'agent 模型流失败');
    input.writer.write({ type: 'error', errorText: errMessage(err) });
    input.writer.write({ type: 'finish', finishReason: 'error' });
    return {
      finishReason: null,
      outcome: { status: 'failed', needsSummary: false, error: 'Agent 流式输出失败' },
      ...resultId(),
    };
  }

  const aborted = input.abortSignal.aborted || sawAbortChunk;
  let outcome = classifyTurnOutcome({
    aborted,
    streamFailed: primaryStreamFailed,
    pendingApproval: sawApproval,
    finishReason,
    lastStepText,
    summaryAttempted: false,
    summaryText: '',
  });

  if (outcome.needsSummary) {
    let summaryText = '';
    let summaryFailed = false;
    try {
      const continuation = buildAgent({
        model: input.model,
        instructions: `${input.instructions}\n\n## 本轮收尾\n${SUMMARY_INSTRUCTION}`,
        tools: input.tools,
        maxSteps: 1,
        toolChoice: 'none',
        ...(input.toolApproval ? { toolApproval: input.toolApproval } : {}),
        ...(input.refineToolInput ? { refineToolInput: input.refineToolInput } : {}),
        ...(input.toolApprovalSecret ? { toolApprovalSecret: input.toolApprovalSecret } : {}),
        callbacks: instrumentCallbacks(
          input.callbacks,
          (stepText) => {
            summaryText = stepText.trim();
          },
          () => undefined,
        ),
      });
      const combined = [...input.modelMessages, ...responseMessages];
      const summaryMessages = input.contextManager
        ? (() => {
            const compacted = input.contextManager.compactForSummary(combined, lastStepInputTokens);
            return compacted.changed ? compacted.messages : combined;
          })()
        : combined;
      const continuationStream = await continuation.stream({
        messages: summaryMessages,
        abortSignal: input.abortSignal,
      });
      const second = toUIMessageStream({
        stream: continuationStream.stream,
        tools: input.tools,
        originalMessages: input.originalMessages,
        sendStart: false,
        sendFinish: true,
        generateMessageId: () => responseMessageId ?? randomUUID(),
        messageMetadata: input.messageMetadata,
        onError: (err: unknown) => errMessage(err),
      });
      const reader2 = second.getReader();
      let sawFinish = false;
      while (true) {
        const { done, value } = await reader2.read();
        if (done) break;
        if (value.type === 'error') {
          // 收尾总结失败不能把主 run 打成 failed：吞掉 error chunk，稍后标 incomplete。
          summaryFailed = true;
          log.warn({ errorText: value.errorText }, '步数用尽后的收尾总结失败');
          continue;
        }
        if (value.type === 'finish') sawFinish = true;
        input.writer.write(value);
      }
      if (summaryFailed && !sawFinish) {
        input.writer.write({ type: 'finish', finishReason: 'stop' });
      }
    } catch (err) {
      if (input.abortSignal.aborted) {
        input.writer.write({ type: 'abort' });
        return {
          finishReason,
          outcome: { status: 'aborted', needsSummary: false },
          ...resultId(),
        };
      }
      log.warn({ err }, '步数用尽后的收尾总结失败');
      summaryFailed = true;
      input.writer.write({ type: 'finish', finishReason: 'stop' });
    }
    outcome = classifyTurnOutcome({
      aborted: input.abortSignal.aborted,
      streamFailed: false,
      pendingApproval: sawApproval,
      finishReason,
      lastStepText,
      summaryAttempted: true,
      summaryText,
      summaryFailed,
    });
  } else {
    input.writer.write({
      type: 'finish',
      finishReason: primaryStreamFailed ? 'error' : (finishReason ?? 'stop'),
    });
  }

  return { finishReason, outcome, ...resultId() };
}
