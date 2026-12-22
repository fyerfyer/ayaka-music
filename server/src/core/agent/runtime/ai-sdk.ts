/**
 * AI SDK 7 ToolLoopAgent 组装：模型走 OpenAI 兼容端点，工具为 ToolSpec 构建的 ToolSet。
 * stopWhen = 步数上限；toolCallConcurrency = 1（写工具与音源请求都按顺序执行，避免平台风控叠加）。
 */
import {
  ToolLoopAgent,
  stepCountIs,
  type GenerateTextOnAbortCallback,
  type GenerateTextOnEndCallback,
  type GenerateTextOnStepEndCallback,
  type GenerateTextOnStepStartCallback,
  type LanguageModel,
  type OnToolExecutionEndCallback,
  type OnToolExecutionStartCallback,
  type PrepareStepFunction,
  type StreamTextOnErrorCallback,
  type ToolSet,
  type ToolInputRefinement,
} from 'ai';
import type { AgentToolApproval } from '../approval/policy.js';

export interface AgentRuntimeCallbacks {
  onStepStart?: GenerateTextOnStepStartCallback<ToolSet>;
  onStepEnd?: GenerateTextOnStepEndCallback<ToolSet>;
  onToolExecutionStart?: OnToolExecutionStartCallback<ToolSet>;
  onToolExecutionEnd?: OnToolExecutionEndCallback<ToolSet>;
  onEnd?: GenerateTextOnEndCallback<ToolSet>;
  onAbort?: GenerateTextOnAbortCallback<ToolSet>;
  onError?: StreamTextOnErrorCallback;
}

export interface BuildAgentInput {
  model: LanguageModel;
  instructions: string;
  tools: ToolSet;
  maxSteps: number;
  toolChoice?: 'auto' | 'none' | 'required';
  prepareStep?: PrepareStepFunction<ToolSet>;
  toolApproval?: AgentToolApproval;
  /** 写工具输入在审批/执行前用服务端索引补全展示元数据。 */
  refineToolInput?: ToolInputRefinement<ToolSet>;
  /** AI SDK 原生审批 HMAC 签名密钥（进程内随机，重启后旧审批 fail-closed）。 */
  toolApprovalSecret?: string | Uint8Array;
  callbacks?: AgentRuntimeCallbacks;
}

export function buildAgent(input: BuildAgentInput): ToolLoopAgent<never, ToolSet> {
  const callbacks = input.callbacks ?? {};
  return new ToolLoopAgent<never, ToolSet>({
    model: input.model,
    instructions: input.instructions,
    tools: input.tools,
    stopWhen: stepCountIs(input.maxSteps),
    toolCallConcurrency: 1,
    ...(input.toolChoice ? { toolChoice: input.toolChoice } : {}),
    ...(input.prepareStep ? { prepareStep: input.prepareStep } : {}),
    ...(input.toolApproval ? { toolApproval: input.toolApproval } : {}),
    ...(input.refineToolInput ? { experimental_refineToolInput: input.refineToolInput } : {}),
    ...(input.toolApprovalSecret ? { experimental_toolApprovalSecret: input.toolApprovalSecret } : {}),
    ...(callbacks.onStepStart ? { onStepStart: callbacks.onStepStart } : {}),
    ...(callbacks.onStepEnd ? { onStepEnd: callbacks.onStepEnd } : {}),
    ...(callbacks.onToolExecutionStart
      ? { onToolExecutionStart: callbacks.onToolExecutionStart }
      : {}),
    ...(callbacks.onToolExecutionEnd ? { onToolExecutionEnd: callbacks.onToolExecutionEnd } : {}),
    ...(callbacks.onEnd ? { onEnd: callbacks.onEnd } : {}),
    ...(callbacks.onAbort ? { onAbort: callbacks.onAbort } : {}),
    ...(callbacks.onError ? { onError: callbacks.onError } : {}),
  });
}
