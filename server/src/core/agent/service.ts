/**
 * AgentService：一轮对话 = 校验 → 上下文压缩 → 组装 ToolLoopAgent → UIMessage 流式 → resumable。
 * 消息落库：chat 开始 upsert 最后一条 user / 审批续跑 assistant，流结束在 onEnd 落最终 assistant；
 * 前端 ThreadHistoryAdapter 仍保留分支/编辑/删除等幂等写入。resumable 只在 run 进行中提供字节重放，
 * 完成态以 agent_messages 为准。审批使用 AI SDK 原生 toolApproval：挂起后下一次 chat 请求携带
 * tool-approval-response 继续，不再需要 run 快照、/approve 路由或自定义 data-tool-approval part。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  toUIMessageStream,
  type LanguageModel,
  type UIMessage,
} from 'ai';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { LlmChat } from '../llm/gateway.js';
import { createLlmModel } from '../llm/gateway.js';
import { ModelInfoCache } from '../llm/model-info.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { SearchService } from '../search/sources/service.js';
import type { Library } from '../library/index.js';
import type { PlaybackService } from '../playback/index.js';
import type { Downloader } from '../downloader/index.js';
import { errMessage, statusError } from '../errors.js';
import { emitEvent } from '../events.js';
import { getLogger } from '../logging.js';
import { buildSystemPrompt, computePromptVersion, validatePromptContext } from './prompts.js';
import { toolSummary, toolsetHash } from './tools/spec.js';
import { buildAgent, type AgentRuntimeCallbacks } from './runtime/ai-sdk.js';
import { RunRegistry } from './run/registry.js';
import { RunRecorder } from './run/recorder.js';
import type { RunStore } from './run/store.js';
import {
  getResumableStreams,
  wrapResumable,
  type ResumableStatus,
  type ResumableStreamsPort,
} from './streaming.js';
import { resolveContextBudget } from './context/budget.js';
import { resolveToolSpecs, type AgentToolInjection } from '@ayaka-music-pipe/agent-kit';
import { buildContext, pruneModelMessages } from './context/builder.js';
import { createAgentToolSpecs } from './tools/registry.js';
import { ToolExecutor } from './tools/executor.js';
import { findRecentItem, listRecentItems, rememberItems } from './tools/recent-results.js';
import { createKnowledgeService, type KnowledgeService } from './knowledge/index.js';
import { createTasteService, type TasteService } from './taste/index.js';
import type { SubscriptionDiscoveryService } from '../subscriptions/discovery/index.js';
import type { SubscriptionService } from '../subscriptions/service.js';
import { resolveWebSearchProvider } from './web-search/provider.js';
import { loadSkills, type SkillRegistry } from './skills.js';
import { getConfig } from '../../config/index.js';
import { ThreadStore, extractTitle, generateThreadTitle, toMessageRow } from './threads.js';
import { verifyApprovalContinuation } from './approval/verify.js';
import { buildWriteInputRefiners } from './tools/write-input.js';

const log = getLogger('agent');
export const DEFAULT_MAX_STEPS = 10;
/** 进程内审批签名密钥：防客户端伪造 approval-responded；重启后旧审批 fail-closed。 */
const APPROVAL_SECRET = randomBytes(32);

/** 前端 sendAutomaticallyWhen 触发的审批恢复请求最后一条是 assistant（带 approval-responded part）。 */
function isApprovalContinuation(messages: UIMessage[]): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return false;
  return last.parts.some((part) => {
    if (!part.type.startsWith('tool-')) return false;
    const approval = (part as { approval?: { approved?: boolean } }).approval;
    return approval?.approved !== undefined;
  });
}

function hasPendingApproval(message: UIMessage | undefined): boolean {
  if (!message) return false;
  return message.parts.some((part) => {
    if (!part.type.startsWith('tool-')) return false;
    return (part as { state?: string }).state === 'approval-requested';
  });
}

export interface AgentServiceServices {
  library?: Library;
  playback?: PlaybackService;
  downloader?: Downloader;
  runStore?: RunStore;
  /** 本地音频画像（可选；缺省时 analyze_track 只用元数据）。 */
  audio?: import('../audio/index.js').AudioProfileService;
  /** 单测可注入已有注册表；默认按 config agent.skills.dirs 加载 */
  skills?: SkillRegistry;
  /** 单测可注入替身；默认按 config agent.knowledge.* 创建外部 provider 客户端 */
  knowledge?: KnowledgeService | null;
  /** 单测可注入替身；默认读取 config agent.taste.dirs + library 自动画像 */
  taste?: TasteService;
  /** 订阅服务（index.ts 注入；单测可省）。 */
  subscriptions?: {
    service: SubscriptionService;
    discovery: SubscriptionDiscoveryService;
  };
  /** 注入额外工具（应用/插件/测试）；provider 形式会给工具 id 加命名空间。 */
  tools?: AgentToolInjection;
  /** 单测可注入 LanguageModel 替身；默认按 llm 配置创建 OpenAI 兼容模型。 */
  model?: LanguageModel;
  /** 可续传流 port；默认进程内 store。 */
  streams?: ResumableStreamsPort;
}

export class AgentService {
  private readonly runs = new RunRegistry();
  private readonly skills: SkillRegistry;
  private readonly knowledge: KnowledgeService | null;
  private readonly taste: TasteService;
  private readonly modelInfo = new ModelInfoCache();
  private readonly streams: ResumableStreamsPort;
  private promptValidated = false;

  constructor(
    private readonly llm: LlmChat,
    private readonly manager: PluginManager,
    private readonly search: SearchService,
    private readonly threads: ThreadStore,
    private readonly getSetting: (key: string) => string | null,
    private readonly services: AgentServiceServices = {},
  ) {
    this.skills = services.skills ?? loadSkills(getConfig().agent.skills.dirs);
    this.knowledge =
      services.knowledge === undefined ? createKnowledgeService(getConfig()) : services.knowledge;
    this.taste =
      services.taste ?? createTasteService(getConfig(), services.library ?? null);
    this.streams = services.streams ?? getResumableStreams();
  }

  async chat(input: { threadId?: string | null; messages: UIMessage[] }): Promise<Response> {
    const messages = input.messages;
    this.knowledge?.setExternal(getConfig().agent.knowledge.external);
    if (messages.length === 0) throw statusError(400, 'messages 不能为空');
    const last = messages[messages.length - 1]!;
    if (last.role !== 'user' && !isApprovalContinuation(messages)) {
      throw statusError(400, '最后一条消息必须是 user 或审批响应');
    }
    const llmConfig = this.llm.config();
    if (!llmConfig) {
      throw statusError(400, '未配置 AI：请在 config/ayaka.yaml 或设置页配置 ai.base_url / ai.api_key / ai.model');
    }

    const fallbackTitle = extractTitle(messages);
    let threadId = input.threadId ?? null;
    // 服务端新建线程先用空标题，确保 needsLlmTitle 不被 fallback 抢先置 false；
    // fallback 只用于侧栏即时可读，run 结束后仍会尝试 LLM 标题。
    if (threadId) {
      threadId = this.threads.ensureThread(threadId, '').id;
    } else {
      threadId = this.threads.createThread('').id;
    }
    const needsLlmTitle = !this.threads.getThread(threadId).title;
    if (needsLlmTitle) this.threads.ensureFallbackTitle(threadId, fallbackTitle);

    // 审批续跑先验证：服务端必须存在对应的 approval-requested 消息，入参 hash 必须一致。
    if (isApprovalContinuation(messages)) {
      this.verifyApprovalContinuation(threadId, last);
    }

    // 旧 run 仍在跑时先中止并等它 onEnd 落库，再写新消息；
    // 否则旧 run 的 partial assistant 可能在时间上晚于新 user 消息落库，成为最新一行。
    if (this.runs.isRunning(threadId)) {
      log.warn({ threadId }, '线程有运行中的任务，中止旧任务并等待收尾');
      const finished = await this.runs.abortAndWait(threadId);
      if (!finished) log.warn({ threadId }, '旧 run 未在超时内收尾，继续开始新一轮');
    }

    // 落本次请求里的所有新消息（正常 chat 只有最后一条 user；审批续跑会带 approval-responded）。
    this.persistInputMessages(threadId, messages);

    const streamId = randomUUID();
    const runId = randomUUID();
    const controller = new AbortController();
    this.runs.start({ threadId, runId, streamId, controller, startedAt: Date.now() });
    log.info({ threadId, runId, streamId }, 'agent run 开始');
    emitEvent('agent', { type: 'run-started', threadId, runId });

    let recorder: RunRecorder | null = null;
    const finishRun = (status: string, error?: string): void => {
      if (this.runs.finish(threadId, runId)) {
        log.info({ threadId, runId, status, ...(error ? { error } : {}) }, 'agent run 结束');
        emitEvent('agent', { type: 'run-finished', threadId, runId });
      }
    };

    try {
      const toolDeps = this.buildToolDeps();
      const specs = resolveToolSpecs(
        createAgentToolSpecs(toolDeps),
        this.services.tools ?? [],
      );
      const promptSkills = specs.some((spec) => spec.id === 'load_skill')
        ? this.skills.skills
        : [];
      const toolIndex = specs.map((spec) => ({
        id: spec.id,
        summary: toolSummary(spec),
        mutates: spec.mutates,
        approval:
          spec.approval === 'never'
            ? ('never' as const)
            : spec.approval === 'always'
              ? ('always' as const)
              : ('conditional' as const),
      }));
      if (!this.promptValidated) {
        for (const warning of validatePromptContext({
          tools: toolIndex,
          skills: promptSkills,
        })) {
          log.warn({ warning: warning.code }, warning.message);
        }
        this.promptValidated = true;
      }
      const promptVersion = computePromptVersion(promptSkills);
      const toolsetHashValue = toolsetHash(specs);
      // 工具 trace 统一走 AI SDK 的 onToolExecutionStart/End；ToolExecutor 不再重复记录，
      // 否则每个 tool step 会在 agent_steps 里落两行（实测）。
      const executor = new ToolExecutor();
      const tools = executor.buildAll(specs);
      const toolApproval = executor.approvalConfig(specs, this.approvalEnabled());
      const plugins = this.manager
        .list()
        .plugins.filter((p) => p.enabled && p.capabilities.includes('search'))
        .map((p) => ({
          platform: p.platform,
          displayName: p.displayName,
          supportedSearchType: p.supportedSearchType,
        }));
      const systemPrompt = buildSystemPrompt({
        now: new Date(),
        plugins,
        tools: toolIndex,
        skills: promptSkills,
        tasteProfile: this.taste.renderPrompt(),
        preferences: {
          vocaloidCoverOnly: getConfig().agent.preferences.vocaloidCoverOnly,
        },
      });
      const lastRun = this.services.runStore?.listRuns(threadId, 1)[0];
      const budget = resolveContextBudget({
        configuredBudget: this.numberSetting('agent.context.budget_tokens'),
        configuredWindow: this.numberSetting('agent.context.window_tokens'),
        providerWindow: await this.modelInfo.contextWindow(llmConfig).catch(() => null),
      });
      const toolSummarizers = Object.fromEntries(
        specs
          .filter((spec) => spec.summarize)
          .map((spec) => [spec.id, (output: unknown) => spec.summarize!(output as never)]),
      );
      const context = buildContext(messages, {
        inputBudgetTokens: budget.budget,
        // 用最后一个 step 的 input_tokens 做预算；input_tokens 是整轮累计成本，不能混用。
        lastInputTokens: lastRun?.last_input_tokens ?? null,
        toolSummarizers,
      });
      log.debug(
        { budget: budget.budget, source: budget.source, window: budget.window, context: context.basis },
        'agent context budget',
      );
      const runRecorder = new RunRecorder(this.services.runStore, {
        runId,
        threadId,
        model: llmConfig.model,
        promptVersion,
        toolsetHash: toolsetHashValue,
      });
      recorder = runRecorder;
      runRecorder.start();
      const callbacks = this.agentCallbacks(runRecorder);
      const model = this.services.model ?? createLlmModel(llmConfig);
      const refineToolInput = toolDeps.resolveItem
        ? buildWriteInputRefiners(specs, toolDeps.resolveItem)
        : undefined;
      const agent = buildAgent({
        model,
        instructions: systemPrompt,
        tools,
        maxSteps: this.maxSteps(),
        ...(toolApproval ? { toolApproval } : {}),
        ...(refineToolInput ? { refineToolInput } : {}),
        toolApprovalSecret: APPROVAL_SECRET,
        callbacks,
      });
      const rawModelMessages = await convertToModelMessages(context.messages, {
        tools,
        // 历史里可能有中止时悬挂的工具调用；不要让它们进入模型消息序列。
        ignoreIncompleteToolCalls: true,
      });
      const modelMessages = pruneModelMessages(rawModelMessages);
      const agentStream = await agent.stream({
        messages: modelMessages,
        abortSignal: controller.signal,
      });

      let streamFailed = false;
      const uiStream = createUIMessageStream({
        originalMessages: messages,
        execute: async ({ writer }) => {
          let wroteText = false;
          let sawApproval = false;
          let responseMessageId: string | undefined;
          const metadata = {
            runId,
            model: llmConfig.model,
            promptVersion,
            toolsetHash: toolsetHashValue,
          };
          const first = toUIMessageStream({
            stream: agentStream.stream,
            tools,
            originalMessages: messages,
            sendStart: true,
            sendFinish: false,
            messageMetadata: () => metadata,
            onError: (err: unknown) => errMessage(err),
          });
          const reader = first.getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value.type === 'start' && value.messageId) responseMessageId = value.messageId;
            if (value.type === 'text-delta') wroteText = true;
            if (value.type === 'tool-approval-request') sawApproval = true;
            writer.write(value);
          }
          const finishReason = await agentStream.finishReason;
          // 步数上限打满时最后一轮停在工具调用（finishReason=tool-calls 且无文本产出）：
          // 按"以已有结果收尾"的约定补一轮纯文本总结；审批挂起/已有文本时不做。
          if (!sawApproval && !wroteText && finishReason === 'tool-calls') {
            const responseMessages = await agentStream.responseMessages;
            const continuation = buildAgent({
              model,
              instructions: systemPrompt,
              tools,
              maxSteps: 1,
              toolChoice: 'none',
              ...(toolApproval ? { toolApproval } : {}),
              ...(refineToolInput ? { refineToolInput } : {}),
              toolApprovalSecret: APPROVAL_SECRET,
              callbacks: this.agentCallbacks(runRecorder),
            });
            const continuationStream = await continuation.stream({
              messages: [...modelMessages, ...responseMessages],
              abortSignal: controller.signal,
            });
            const second = toUIMessageStream({
              stream: continuationStream.stream,
              tools,
              originalMessages: messages,
              sendStart: false,
              sendFinish: true,
              generateMessageId: () => responseMessageId ?? randomUUID(),
              messageMetadata: () => metadata,
              onError: (err: unknown) => errMessage(err),
            });
            const reader2 = second.getReader();
            while (true) {
              const { done, value } = await reader2.read();
              if (done) break;
              writer.write(value);
            }
          } else {
            writer.write({ type: 'finish', finishReason: finishReason ?? 'stop' });
          }
        },
        onEnd: async ({ messages: finalMessages, isAborted, responseMessage }) => {
          const lastAssistant = [...finalMessages].reverse().find((m) => m.role === 'assistant');
          const status = isAborted
            ? 'aborted'
            : streamFailed
              ? 'failed'
              : hasPendingApproval(lastAssistant)
                ? 'waiting_approval'
                : 'completed';
          // onEnd 会在流 close 前 await；先落 DB 再广播 run-finished，
          // 保证客户端看到完成事件 / 后续 resume 读到 done 时最终回答已经存在。
          this.persistResponseMessage(threadId, responseMessage, finalMessages);
          this.recordDeniedApprovals(recorder, messages, finalMessages);
          recorder?.finish(status, streamFailed ? 'Agent 流式输出失败' : null);
          // 先释放 run registry / 广播 run-finished，再做标题 LLM：
          // 标题生成慢时不能让侧栏一直显示“运行中”、也不能拖住下一次发送。
          finishRun(status);
          if (needsLlmTitle && !isAborted) {
            void this.ensureThreadTitle(threadId!, finalMessages)
              .then(() => emitEvent('agent', { type: 'thread-title', threadId: threadId! }))
              .catch((err: unknown) => {
                log.warn({ err }, '会话标题生成失败');
              });
          }
        },
        onError: () => {
          // 这里不能提前 finishRun：onError 早于 onEnd，提前释放 registry 会让
          // abortAndWait 在新一轮落库前返回，旧 partial assistant 反而成为最新一行。
          streamFailed = true;
          return 'Agent 运行出错';
        },
      });
      return wrapResumable(
        streamId,
        createUIMessageStreamResponse({ stream: uiStream }),
        this.streams,
      );
    } catch (err) {
      recorder?.finish('failed', errMessage(err));
      finishRun('failed', errMessage(err));
      throw statusError(502, `Agent 运行失败: ${errMessage(err)}`);
    }
  }

  isRunning(threadId: string): boolean {
    return this.runs.isRunning(threadId);
  }

  abort(threadId: string, runId?: string): boolean {
    return this.runs.abort(threadId, runId);
  }

  /** 删除/归档线程前调用：中止并等 onEnd 收尾，避免删完又被写入一条消息。 */
  abortAndWait(threadId: string, timeoutMs = 10_000): Promise<boolean> {
    return this.runs.abortAndWait(threadId, timeoutMs);
  }

  /** 进程退出：中止所有线程的活跃 run。 */
  abortAll(): number {
    return this.runs.abortAll();
  }

  /** 进程退出：中止并等待所有活跃 run 收尾（有上限）。 */
  abortAllAndWait(timeoutMs = 5_000): Promise<number> {
    return this.runs.abortAllAndWait(timeoutMs);
  }

  resumeStream(streamId: string): Promise<ReadableStream<Uint8Array> | null> {
    return this.streams.resume(streamId);
  }

  async resumeStatus(streamId: string): Promise<ResumableStatus> {
    const status = await this.streams.status(streamId);
    log.info({ streamId, status }, 'agent resume 状态');
    return status;
  }

  /** 供 /messages 让新 tab / 刷新后的前端发现仍在跑的 stream。 */
  activeRun(threadId: string): { runId: string; streamId: string; startedAt: number } | null {
    const run = this.runs.get(threadId);
    if (!run) return null;
    return { runId: run.runId, streamId: run.streamId, startedAt: run.startedAt };
  }

  /**
   * 落本次请求里的所有新消息（正常 chat 是新增 user；分支/编辑可能一次带来多条）。
   * 已存在的行默认不覆盖（请求体可能带 trimOldImageParts 处理过的旧图片），
   * 只有审批续跑需要把同 id 的 assistant 从 approval-requested 更新为 approval-responded。
   */
  private persistInputMessages(threadId: string, messages: UIMessage[]): void {
    let existing: Set<string>;
    try {
      existing = new Set(this.threads.listMessages(threadId).map((row) => row.id));
    } catch (err) {
      log.warn({ err, threadId }, '读取已有消息失败，跳过输入落库');
      return;
    }
    const lastIndex = messages.length - 1;
    for (const [index, message] of messages.entries()) {
      if (message.parts.length === 0 || message.role === 'system') continue;
      try {
        if (existing.has(message.id)) {
          if (index === lastIndex && message.role === 'assistant' && isApprovalContinuation(messages)) {
            const row = this.threads.getMessage(threadId, message.id);
            this.threads.upsertMessage(
              threadId,
              toMessageRow(message, row?.parent_id ?? null),
            );
          }
          continue;
        }
        const parentId = index > 0 ? messages[index - 1]!.id : null;
        this.threads.upsertMessage(threadId, toMessageRow(message, parentId));
      } catch (err) {
        log.warn({ err, threadId, messageId: message.id }, '输入消息落库失败');
      }
    }
  }

  /** 校验审批续跑：服务端必须存有同 id assistant 的 approval-requested 且入参 hash 一致。 */
  private verifyApprovalContinuation(threadId: string, incoming: UIMessage): void {
    const row = this.threads.getMessage(threadId, incoming.id);
    if (!row) {
      throw statusError(400, '审批消息不存在：服务端没有这条待审批消息，请重新发起操作');
    }
    let stored: UIMessage;
    try {
      const content = JSON.parse(row.content) as Omit<UIMessage, 'id'>;
      stored = { ...content, id: row.id } as UIMessage;
    } catch {
      throw statusError(400, '审批消息损坏，请重新发起操作');
    }
    const verdict = verifyApprovalContinuation(stored, incoming);
    if (!verdict.ok) {
      log.warn({ threadId, messageId: incoming.id, error: verdict.error }, '审批续跑校验失败');
      throw statusError(400, verdict.error);
    }
  }

  /** 审批拒绝要进 trace：被拒绝的工具没有执行，不能留下“成功”步骤或空白。 */
  private recordDeniedApprovals(
    recorder: RunRecorder | null,
    original: UIMessage[],
    finalMessages: UIMessage[],
  ): void {
    if (!recorder) return;
    // 已经是历史 output-denied 的 toolCallId 不重复记；审批续跑会复用同一条
    // assistant 消息 id，因此不能用“消息 id 是否新增”来判断。
    const seen = new Set<string>();
    for (const message of original) {
      for (const part of message.parts) {
        if (!part.type.startsWith('tool-')) continue;
        const toolPart = part as { state?: string; toolCallId?: string };
        if (toolPart.state === 'output-denied' && toolPart.toolCallId) seen.add(toolPart.toolCallId);
      }
    }
    for (const message of finalMessages) {
      if (message.role !== 'assistant') continue;
      for (const part of message.parts) {
        if (!part.type.startsWith('tool-')) continue;
        const toolPart = part as {
          state?: string;
          toolName?: string;
          toolCallId?: string;
          approval?: { reason?: string };
        };
        if (toolPart.state !== 'output-denied') continue;
        if (toolPart.toolCallId && seen.has(toolPart.toolCallId)) continue;
        if (toolPart.toolCallId) seen.add(toolPart.toolCallId);
        recorder.toolDenied(
          toolPart.toolName ?? part.type.replace(/^tool-/, ''),
          toolPart.toolCallId ?? '',
          toolPart.approval?.reason,
        );
      }
    }
  }

  /**
   * 落最终 assistant：responseMessage 已包含文本/工具/审批 parts 与 metadata。
   * 已有的 parent_id 优先（审批续跑会更新同一行），否则取 finalMessages 前一条。
   */
  private persistResponseMessage(
    threadId: string,
    message: UIMessage,
    finalMessages: UIMessage[],
  ): void {
    if (message.role !== 'assistant' || message.parts.length === 0) return;
    try {
      const index = finalMessages.findIndex((item) => item.id === message.id);
      const existing = this.threads.getMessage(threadId, message.id);
      const computedParentId =
        index > 0
          ? finalMessages[index - 1]!.id
          : finalMessages.length > 1
            ? finalMessages[finalMessages.length - 2]!.id
            : null;
      const parentId = existing ? existing.parent_id : computedParentId;
      this.threads.upsertMessage(threadId, toMessageRow(message, parentId));
      log.debug(
        { threadId, messageId: message.id, parts: message.parts.length },
        'assistant 消息已落库',
      );
    } catch (err) {
      log.warn({ err, threadId, messageId: message.id }, 'assistant 消息落库失败');
    }
  }

  private agentCallbacks(recorder: RunRecorder): AgentRuntimeCallbacks {
    return {
      onStepStart: () => recorder.modelStepStart(),
      onStepEnd: (step) => recorder.modelStepEnd(step),
      onToolExecutionStart: (event) => recorder.toolStart(event),
      onToolExecutionEnd: (event) => recorder.toolEnd(event),
      onEnd: (event) => recorder.addUsage(event.usage, event.finalStep?.usage),
      onAbort: () => recorder.finish('aborted'),
      onError: () => recorder.finish('failed'),
    };
  }

  private buildToolDeps(): Parameters<typeof createAgentToolSpecs>[0] {
    const { library, playback, downloader, audio } = this.services;
    const resolveItem = (platform: string, id: string): MusicItem | null =>
      findRecentItem(platform, id) ?? library?.getTrack(platform, id) ?? null;
    const write =
      library && playback && downloader
        ? {
            resolveItem,
            createPlaylist: (name: string, items: MusicItem[]) => {
              const playlist = library.createPlaylist(name);
              library.addPlaylistItems(playlist.id, items);
              return { playlistId: playlist.id, name: playlist.name, count: items.length };
            },
            addToPlaylist: (playlistId: number, items: MusicItem[]) => {
              const playlist = library.getPlaylist(playlistId);
              if (!playlist) throw statusError(404, `歌单不存在: ${playlistId}`);
              library.addPlaylistItems(playlistId, items);
              return { playlistId, name: playlist.name, count: items.length };
            },
            enqueueItems: (items: MusicItem[], mode: 'append' | 'next' | 'now') => {
              if (mode === 'now') {
                const item = items[0];
                if (!item) throw statusError(400, '条目为空');
                void playback.playItem(item);
                return { count: 1, mode };
              }
              playback.addToQueue(items, mode === 'next');
              return { count: items.length, mode };
            },
            downloadItems: (items: MusicItem[], quality?: Parameters<Downloader['enqueue']>[1]) => {
              const result = downloader.enqueueMany(items, quality);
              return { count: result.added + result.reused };
            },
          }
        : undefined;
    return {
      searchAll: (query, page, type, platforms, options) =>
        this.search.search({
          query,
          page,
          type,
          ...(platforms ? { platforms } : {}),
          ...(options ?? {}),
        }).then((r) => {
          rememberItems(r.music);
          return r;
        }),
      getArtistWorks: (artist, page) =>
        this.manager.getArtistWorks(artist, page).then((r) => {
          rememberItems(r.data);
          return r;
        }),
      importFromUrl: (url) =>
        this.manager.importFromUrl(url).then((r) => {
          if (r) rememberItems(r.items);
          return r;
        }),
      webSearch: resolveWebSearchProvider(this.getSetting),
      ...(this.knowledge
        ? {
            knowledge: {
              externalSearch: (input) => this.knowledge!.externalSearch(input),
              similarArtists: (artist, limit) => this.knowledge!.similarArtists(artist, limit),
            },
          }
        : {}),
      taste: this.taste,
      ...(library
        ? {
            library: {
              source: library,
              ...(this.services.subscriptions
                ? {
                    subscriptionStats: () => {
                      const overview = this.services.subscriptions!.service.overview();
                      return {
                        groups: overview.groups.length,
                        sources:
                          overview.groups.reduce(
                            (count, group) => count + group.targets.length,
                            0,
                          ) + overview.standalone.length,
                        unread: overview.unreadTotal,
                      };
                    },
                  }
                : {}),
            },
          }
        : {}),
      ...(audio ? { audio } : {}),
      resolveItem,
      recentItems: listRecentItems,
      hasLocalAudio: (platform, id) => Boolean(library?.findLocalPath(platform, id)),
      vocaloidCoverOnly: getConfig().agent.preferences.vocaloidCoverOnly,
      sourcePolicy: this.manager.sourcePolicy(),
      skills: this.skills,
      ...(this.services.subscriptions ? { subscriptions: this.services.subscriptions } : {}),
      ...(write ? { write } : {}),
    };
  }

  private maxSteps(): number {
    const raw = Number(this.getSetting('agent.max_steps') ?? DEFAULT_MAX_STEPS);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MAX_STEPS;
  }

  private numberSetting(key: string): number | null {
    const raw = this.getSetting(key);
    if (raw === null || raw.trim() === '') return null;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  private approvalEnabled(): boolean {
    return (this.getSetting('agent.require_approval') ?? 'true') === 'true';
  }

  private async ensureThreadTitle(threadId: string, finalMessages: UIMessage[]): Promise<void> {
    const raw = extractTitle(finalMessages, 500);
    if (!raw) return;
    // 图片消息不能只拿文字去问标题模型：模型看不到图，会把“这张图是什么歌”误答成“没有收到图片”。
    const hasImage = finalMessages.some(
      (message) => message.role === 'user' && message.parts.some((part) => part.type === 'file'),
    );
    if (hasImage) {
      const title = raw === '图片消息' ? raw : `${raw.slice(0, 24)}（图片）`;
      this.threads.renameThread(threadId, title);
      return;
    }
    const title = (await generateThreadTitle(this.llm, raw)) ?? extractTitle(finalMessages);
    if (title) this.threads.renameThread(threadId, title);
  }
}
