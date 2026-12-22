/**
 * 上下文压缩策略：基于 provider 真实 input_tokens 的反馈式压缩。
 * 底层使用 AI SDK 7.1 的 ModelMessage 原语（mapToolResults/splitMessages/pruneMessages/validateModelMessages）。
 *
 * 两级策略：
 * - 阶段 1 trim-tools：压缩旧工具结果（保留最近 N 个工具交换完整）、移除旧 reasoning；
 * - 阶段 2 drop-exchanges：超过工作预算/硬上限时按交换边界丢弃更早历史，保留当前 user 消息 + 最近交换 + 确定性摘要。
 * 只在阈值触发，并带滞回，避免每一步改写前缀导致 prompt cache 持续失效。
 */
import {
  createSummaryMessage,
  extractSummary,
  mapToolResults,
  pruneMessages,
  splitMessages,
  validateModelMessages,
  type ModelMessage,
  type PrepareStepFunction,
  type ToolSet,
} from 'ai';
import { wrapUntrustedToolOutput } from '@ayaka-music-pipe/agent-kit';
import { getLogger } from '../../logging.js';
import type { ContextBudgetResult } from './budget.js';

const log = getLogger('agent-context');

export const COMPRESSED_TOOL_MARKER = '【较早工具结果已压缩】';
const RETRIGGER_HEADROOM = 1.15;
const FALLBACK_TOOL_CHARS = 240;
const SUMMARY_MAX_CHARS = 1_200;
/**
 * 前缀缓存下改写历史的真实成本远高于 nominal 节省（DeepSeek cache hit 价约为 miss 的 1/50）：
 * 一次缩写比例很低的改写（如只压掉 5% 旧工具结果）会让几乎整个前缀重新按 miss 计费。
 * 无法节省至少 20% 时跳过本次压缩，等上下文真正接近工作预算再做一次更大的压缩；
 * 超过硬上限时不受此限制（安全优先）。
 */
const MIN_COMPACT_SAVINGS_RATIO = 0.2;

export type CompactionStage = 'trim-tools' | 'drop-exchanges';
export type CompactionTrigger = 'pre-turn' | 'step' | 'summary';

export interface CompactionEvent {
  stage: CompactionStage;
  trigger: CompactionTrigger;
  lastInputTokens: number;
  workingBudgetTokens: number;
  triggerTokens: number;
  hardLimitTokens: number | null;
  compressedToolResults: number;
  droppedMessages: number;
  keptRecentExchanges: number;
  summaryChars: number;
  validationErrors?: string[];
}

export interface ToolSummaryReader {
  get(toolCallId: string): string | undefined;
}

export interface CompactionOptions {
  budget: ContextBudgetResult;
  lastInputTokens: number | null;
  toolSummaries?: ToolSummaryReader;
  keepRecentExchanges?: number;
  trigger: CompactionTrigger;
  currentUserText?: string;
}

export interface CompactionResult {
  messages: ModelMessage[];
  changed: boolean;
  event?: CompactionEvent;
}

interface MessagePartLike {
  type?: string;
  text?: string;
  toolName?: string;
  toolCallId?: string;
  output?: { type?: string; value?: unknown };
}

function contentParts(message: ModelMessage): MessagePartLike[] {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  return content as MessagePartLike[];
}

function messageText(message: ModelMessage): string {
  return contentParts(message)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text!)
    .join('\n')
    .trim();
}

function lastUserMessage(messages: readonly ModelMessage[]): ModelMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === 'user' && !(message as { summary?: boolean }).summary) return message;
  }
  return undefined;
}

function hasOldReasoning(messages: readonly ModelMessage[]): boolean {
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === 'assistant') {
      lastAssistant = i;
      break;
    }
  }
  return messages.some((message, index) => {
    if (index >= lastAssistant || message.role !== 'assistant') return false;
    return contentParts(message).some((part) => part.type === 'reasoning');
  });
}

function toolResultText(output: unknown): string | undefined {
  if (!output || typeof output !== 'object') return undefined;
  const value = output as { type?: string; value?: unknown };
  if (value.type !== 'text') return undefined;
  return typeof value.value === 'string' ? value.value : undefined;
}

function clip(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > max ? `${normalized.slice(0, max)}…` : normalized;
}

function buildCompactionSummary(
  older: readonly ModelMessage[],
  toolSummaries: ToolSummaryReader | undefined,
  priorSummaryText?: string,
): string {
  const userLines: string[] = [];
  const assistantLines: string[] = [];
  const toolLines: string[] = [];

  for (const message of older) {
    if (message.role === 'user') {
      if ((message as { summary?: boolean }).summary) continue;
      const text = messageText(message);
      if (text) userLines.push(clip(text, 200));
      continue;
    }
    if (message.role === 'assistant') {
      const text = messageText(message);
      if (text && text.length > 8) assistantLines.push(clip(text, 300));
      continue;
    }
    if (message.role === 'tool') {
      for (const part of contentParts(message)) {
        if (part.type !== 'tool-result') continue;
        const summary = part.toolCallId ? toolSummaries?.get(part.toolCallId) : undefined;
        const raw = toolResultText(part.output);
        const text = summary ?? raw;
        if (text) {
          const name = part.toolName ?? 'tool';
          toolLines.push(clip(`${name}: ${text.replace(COMPRESSED_TOOL_MARKER, '').trim()}`, 160));
        }
      }
    }
  }

  const recentUsers = userLines.slice(-6);
  const recentAssistant = assistantLines.slice(-2);
  const recentTools = toolLines.slice(-12);
  const prior = priorSummaryText
    ? clip(priorSummaryText.replace(/【较早对话摘要】/g, ''), 600)
    : '';
  const sections = [
    '【较早对话摘要】较早的工具调用与中间步骤已压缩，仅保留以下要点；当前用户请求与最近工具结果保持原文。',
    prior ? `此前摘要：\n- ${prior}` : '',
    recentUsers.length > 0 ? `用户请求：\n${recentUsers.map((line) => `- ${line}`).join('\n')}` : '',
    recentAssistant.length > 0 ? `已确认说明：\n${recentAssistant.map((line) => `- ${line}`).join('\n')}` : '',
    recentTools.length > 0 ? `工具事实：\n${recentTools.map((line) => `- ${line}`).join('\n')}` : '',
  ].filter(Boolean);
  const text = sections.join('\n');
  return text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS)}…` : text;
}

function serializedSize(messages: readonly ModelMessage[]): number {
  try {
    return JSON.stringify(messages).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function currentUserFallbackMessage(text: string): ModelMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text: `当前用户请求：${text}` }],
  };
}

function compactToolResults(
  messages: readonly ModelMessage[],
  keepRecent: number,
  toolSummaries: ToolSummaryReader | undefined,
): { messages: ModelMessage[]; compressed: number } {
  let compressed = 0;
  const mapped = mapToolResults(messages, (ctx) => {
    if (ctx.exchangesFromEnd < keepRecent) return undefined;
    if (ctx.output.type !== 'text') return undefined;
    const value = ctx.output.value;
    if (typeof value !== 'string' || value.includes(COMPRESSED_TOOL_MARKER)) return undefined;
    const summary = toolSummaries?.get(ctx.toolCallId)?.trim();
    const body = summary
      ? clip(summary, 400)
      : `${clip(value, FALLBACK_TOOL_CHARS)}[已截断]`;
    compressed += 1;
    return {
      type: 'text' as const,
      value: wrapUntrustedToolOutput(ctx.toolName, `${COMPRESSED_TOOL_MARKER}\n${body}`),
    };
  });
  return { messages: mapped, compressed };
}

function buildEvent(input: {
  stage: CompactionStage;
  trigger: CompactionTrigger;
  budget: ContextBudgetResult;
  lastInputTokens: number;
  compressedToolResults: number;
  droppedMessages: number;
  keptRecentExchanges: number;
  summaryChars: number;
}): CompactionEvent {
  return {
    stage: input.stage,
    trigger: input.trigger,
    lastInputTokens: input.lastInputTokens,
    workingBudgetTokens: input.budget.workingBudget,
    triggerTokens: input.budget.triggerTokens,
    hardLimitTokens: input.budget.hardLimitTokens,
    compressedToolResults: input.compressedToolResults,
    droppedMessages: input.droppedMessages,
    keptRecentExchanges: input.keptRecentExchanges,
    summaryChars: input.summaryChars,
  };
}

function validateRewrite(
  candidate: ModelMessage[],
  original: readonly ModelMessage[],
): { ok: true; messages: ModelMessage[] } | { ok: false; errors: string[] } {
  const checked = validateModelMessages({ messages: candidate, previousMessages: original });
  if (checked.valid) return { ok: true, messages: checked.messages };
  return {
    ok: false,
    errors: checked.issues.map((issue) => `${issue.code}: ${issue.message}`),
  };
}

export function compactModelMessages(
  messages: readonly ModelMessage[],
  options: CompactionOptions,
): CompactionResult {
  const { budget, lastInputTokens } = options;
  if (lastInputTokens === null || messages.length === 0) {
    return { messages: messages as ModelMessage[], changed: false };
  }

  const hardExceeded =
    budget.hardLimitTokens !== null && lastInputTokens > budget.hardLimitTokens;
  const overBudget = lastInputTokens > budget.workingBudget;
  const stage: CompactionStage = hardExceeded || overBudget ? 'drop-exchanges' : 'trim-tools';
  if (stage === 'trim-tools' && lastInputTokens <= budget.triggerTokens) {
    return { messages: messages as ModelMessage[], changed: false };
  }

  const keepRecent = Math.max(1, options.keepRecentExchanges ?? 2);

  // 阶段 1：压缩旧工具结果 + 清理旧 reasoning。
  const toolCompacted = compactToolResults(messages, keepRecent, options.toolSummaries);
  let stage1 = toolCompacted.messages;
  let changed = toolCompacted.compressed > 0;
  if (hasOldReasoning(stage1)) {
    stage1 = pruneMessages({
      messages: stage1,
      reasoning: 'before-last-message',
      toolCalls: 'none',
      emptyMessages: 'remove',
    });
    changed = true;
  }

  let next: ModelMessage[] = stage1;
  let droppedMessages = 0;
  let summaryChars = 0;
  let compressedToolResults = toolCompacted.compressed;
  let keptRecentExchanges = keepRecent;

  if (stage === 'drop-exchanges') {
    // 阶段 2：按交换边界丢更早历史，保留当前 user + 最近交换 + 确定性摘要。
    const summarySource = extractSummary(messages);
    const priorSummaryText = summarySource.summary
      ? clip(messageText(summarySource.summary), 1_200)
      : '';
    const stage2Messages = summarySource.messages;
    const originalUser = lastUserMessage(stage2Messages);
    const currentUserText =
      options.currentUserText ?? (originalUser ? clip(messageText(originalUser), 400) : '');

    const buildAttempt = (recentCount: number) => {
      const trimmed = compactToolResults(stage2Messages, recentCount, options.toolSummaries);
      let base = trimmed.messages;
      if (hasOldReasoning(base)) {
        base = pruneMessages({
          messages: base,
          reasoning: 'before-last-message',
          toolCalls: 'none',
          emptyMessages: 'remove',
        });
      }
      const split = splitMessages({
        messages: base,
        keepCurrentTurn: false,
        keepRecentExchanges: recentCount,
      });
      if (split.older.length === 0) {
        return {
          messages: base,
          droppedMessages: 0,
          summaryChars: 0,
          compressedToolResults: trimmed.compressed,
          keptRecentExchanges: recentCount,
        };
      }
      const summaryText = buildCompactionSummary(
        split.older,
        options.toolSummaries,
        priorSummaryText,
      );
      const summary = createSummaryMessage(summaryText);
      const recentHasUser = split.recent.some((message) =>
        originalUser ? message === originalUser : false,
      );
      // 当前 user 消息必须保留原文（包括图片类无文本消息），避免单轮任务丢失请求。
      const prefix: ModelMessage[] = [...split.system, ...split.custom, summary];
      if (originalUser && !recentHasUser) {
        prefix.push(originalUser);
      } else if (!originalUser && currentUserText) {
        prefix.push(currentUserFallbackMessage(currentUserText));
      }
      return {
        messages: [...prefix, ...split.recent],
        droppedMessages: split.older.length,
        summaryChars: summaryText.length,
        compressedToolResults: trimmed.compressed,
        keptRecentExchanges: recentCount,
      };
    };

    let attempt = buildAttempt(keepRecent);
    if (keepRecent > 1 && (hardExceeded || attempt.droppedMessages === 0)) {
      const retry = buildAttempt(1);
      if (serializedSize(retry.messages) <= serializedSize(attempt.messages)) {
        attempt = retry;
      }
    }
    next = attempt.messages;
    droppedMessages = attempt.droppedMessages;
    summaryChars = attempt.summaryChars;
    compressedToolResults = attempt.compressedToolResults;
    keptRecentExchanges = attempt.keptRecentExchanges;
    changed = changed || droppedMessages > 0 || summaryChars > 0;
  }

  if (!changed) {
    return { messages: messages as ModelMessage[], changed: false };
  }
  // 改写后内容与原文完全等价（例如重复 stage2 只生成相同摘要）不算变化，避免无意义
  // compaction 事件和前缀缓存抖动。
  try {
    const originalSerialized = JSON.stringify(messages);
    const nextSerialized = JSON.stringify(next);
    if (nextSerialized === originalSerialized) {
      return { messages: messages as ModelMessage[], changed: false };
    }
    if (!hardExceeded && originalSerialized.length > 0) {
      const savedRatio = 1 - nextSerialized.length / originalSerialized.length;
      if (savedRatio < MIN_COMPACT_SAVINGS_RATIO) {
        return { messages: messages as ModelMessage[], changed: false };
      }
    }
  } catch {
    // 序列化失败时继续走正常校验路径。
  }

  const checked = validateRewrite(next, messages);
  if (!checked.ok) {
    log.error(
      { stage, trigger: options.trigger, issues: checked.errors },
      'context compaction produced invalid model messages; keep original messages',
    );
    return {
      messages: messages as ModelMessage[],
      changed: false,
      event: {
        ...buildEvent({
          stage,
          trigger: options.trigger,
          budget,
          lastInputTokens,
          compressedToolResults,
          droppedMessages,
          keptRecentExchanges,
          summaryChars,
        }),
        validationErrors: checked.errors,
      },
    };
  }

  return {
    messages: checked.messages,
    changed: true,
    event: buildEvent({
      stage,
      trigger: options.trigger,
      budget,
      lastInputTokens,
      compressedToolResults,
      droppedMessages,
      keptRecentExchanges,
      summaryChars,
    }),
  };
}

export class LoopContextManager {
  private readonly toolSummaries = new Map<string, string>();
  private postCompactionInputTokens: number | null = null;
  private awaitingObservation = false;

  constructor(
    private readonly options: {
      budget: ContextBudgetResult;
      onCompaction?: (event: CompactionEvent) => void;
    },
  ) {}

  rememberToolSummary(toolCallId: string, summary: string): void {
    const text = summary.trim();
    if (!text) return;
    this.toolSummaries.set(toolCallId, clip(text, 1_000));
    while (this.toolSummaries.size > 300) {
      const oldest = this.toolSummaries.keys().next().value;
      if (oldest === undefined) break;
      this.toolSummaries.delete(oldest);
    }
  }

  private reader(): ToolSummaryReader {
    return this.toolSummaries;
  }

  private summarize(result: CompactionResult): CompactionResult {
    if (result.event) this.options.onCompaction?.(result.event);
    if (result.changed) this.awaitingObservation = true;
    return result;
  }

  compactBeforeTurn(
    messages: readonly ModelMessage[],
    lastRunInputTokens: number | null,
    currentUserText?: string,
  ): CompactionResult {
    if (lastRunInputTokens === null) {
      return { messages: messages as ModelMessage[], changed: false };
    }
    const result = compactModelMessages(messages, {
      budget: this.options.budget,
      lastInputTokens: lastRunInputTokens,
      toolSummaries: this.reader(),
      trigger: 'pre-turn',
      ...(currentUserText ? { currentUserText } : {}),
    });
    return this.summarize(result);
  }

  compactForSummary(
    messages: readonly ModelMessage[],
    lastStepInputTokens: number | null,
    currentUserText?: string,
  ): CompactionResult {
    if (lastStepInputTokens === null) {
      return { messages: messages as ModelMessage[], changed: false };
    }
    const result = compactModelMessages(messages, {
      budget: this.options.budget,
      lastInputTokens: lastStepInputTokens,
      toolSummaries: this.reader(),
      trigger: 'summary',
      ...(currentUserText ? { currentUserText } : {}),
    });
    return this.summarize(result);
  }

  private shouldCompactForHysteresis(inputTokens: number): boolean {
    const { budget } = this.options;
    if (budget.hardLimitTokens !== null && inputTokens > budget.hardLimitTokens) return true;
    if (inputTokens > budget.workingBudget) return true;
    if (inputTokens <= budget.triggerTokens) return false;
    if (this.postCompactionInputTokens === null) return true;
    return inputTokens >= this.postCompactionInputTokens * RETRIGGER_HEADROOM;
  }

  prepareStep: PrepareStepFunction<ToolSet> = ({ messages, steps }) => {
    const lastStep = steps.at(-1) as
      | { usage?: { inputTokens?: number | null } }
      | undefined;
    const raw = lastStep?.usage?.inputTokens;
    const inputTokens =
      typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : null;
    if (inputTokens === null) return undefined;

    if (this.awaitingObservation) {
      this.postCompactionInputTokens = inputTokens;
      this.awaitingObservation = false;
    }
    if (!this.shouldCompactForHysteresis(inputTokens)) return undefined;

    const result = compactModelMessages(messages, {
      budget: this.options.budget,
      lastInputTokens: inputTokens,
      toolSummaries: this.reader(),
      trigger: 'step',
    });
    this.summarize(result);
    return result.changed ? { messages: result.messages } : undefined;
  };
}
