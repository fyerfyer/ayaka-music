/**
 * LLM Gateway：应用内所有普通 LLM 调用的唯一入口。
 * 协议层交给 Vercel AI SDK（@ai-sdk/openai-compatible），本类只保留应用侧职责：
 * 配置解析（YAML ai.*，由调用方注入 getter）、provider 创建、超时与重试透传。
 * 端点即任意 OpenAI 兼容服务（DeepSeek / Kimi / ollama 等，由 .env 或设置页配置），代码不感知厂商。
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  generateText,
  tool,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import type { z } from 'zod';

export interface LlmConfig {
  /** OpenAI 兼容端点，形如 https://api.deepseek.com/v1（含或不带 /v1 均可，不带则自动补） */
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type LlmMessage = ModelMessage;

/** provider 名称必须与 createLlmModel() 的 name 一致；providerOptions 按这个名字读取。 */
export const LLM_PROVIDER_NAME = 'llm';

export interface LlmUsage {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  reasoningTokens: number | undefined;
}

export interface LlmChatOptions {
  /** 低温度任务（翻译）用 0.2；调用方可覆盖 */
  temperature?: number;
  /** 单次请求超时（默认 60s） */
  timeoutMs?: number;
  /** 覆盖当前 ai.model（如 lyrics.translate.model）；空/缺省用默认模型 */
  model?: string;
  /** 默认 disabled：辅助任务关闭思考；quality 模式显式 enabled。 */
  thinking?: 'disabled' | 'enabled';
  /** 成功请求的 token 用量，供调用方记录性能与成本。 */
  onUsage?: (usage: LlmUsage) => void;
}

/**
 * LyricService 等消费方依赖的最小接口（单测可注入替身）。
 * config() 每次现取 settings：设置页改了 key 无需重启即生效。
 */
export interface LlmChat {
  config(): LlmConfig | null;
  chat(messages: LlmMessage[], options?: LlmChatOptions): Promise<string>;
  /**
   * 结构化输出：以 tool calling 实现（schema 作为工具入参，由 SDK 校验解析）。
   * 选择 tool 而非 response_format——后者在部分 OpenAI 兼容部署上不被模型遵守。
   */
  complete<S extends z.ZodType>(schema: S, messages: LlmMessage[], options?: LlmChatOptions): Promise<z.output<S>>;
}

const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * DeepSeek V4 默认开启 thinking，而 thinking 模式不接受 tool_choice=required
 * （官方返回 400: Thinking mode does not support this tool_choice）。
 * 翻译/歌词匹配/标题生成不需要推理链，显式关闭可让结构化 tool calling 稳定可用。
 * 该字段由 openai-compatible provider 原样透传；不支持的端点会走降级重试。
 *
 * 注意：providerOptions 的 key 是 provider 名称（createLlmModel 里的 name），
 * 不是包名 openaiCompatible——写错会静默忽略，模型仍按默认 thinking 跑。
 */
export function thinkingProviderOptions(thinking: 'disabled' | 'enabled') {
  if (thinking === 'enabled') return undefined;
  return { [LLM_PROVIDER_NAME]: { thinking: { type: 'disabled' as const } } };
}

function toUsage(usage: LanguageModelUsage): LlmUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.outputTokenDetails.reasoningTokens,
  };
}

function errorText(error: unknown): string {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) {
    const extra = [error.message];
    const detail = error as Error & { responseBody?: unknown; cause?: unknown; data?: unknown };
    if (typeof detail.responseBody === 'string') extra.push(detail.responseBody);
    if (detail.data !== undefined) {
      try {
        extra.push(JSON.stringify(detail.data));
      } catch {
        // 循环引用等序列化失败时忽略
      }
    }
    if (detail.cause !== undefined) extra.push(errorText(detail.cause));
    return extra.join(' ');
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/** 是否是 DeepSeek V4 的「thinking 模式不支持该 tool_choice」错误。 */
export function isThinkingToolChoiceError(error: unknown): boolean {
  return /thinking mode does not support this tool_choice/i.test(errorText(error));
}

/** 端点不认识 thinking 字段（部分 OpenAI 兼容服务会直接 400）。 */
export function isUnsupportedThinkingOptionError(error: unknown): boolean {
  if (isThinkingToolChoiceError(error)) return false;
  const text = errorText(error);
  return /thinking/i.test(text) && /(unsupported|not supported|unknown|unrecognized|invalid|unexpected)/i.test(text);
}

/** 按 OpenAI 兼容配置创建模型实例（LlmGateway 与 Agent runtime 共用）。 */
export function createLlmModel(config: LlmConfig): LanguageModel {
  const provider = createOpenAICompatible({
    name: LLM_PROVIDER_NAME,
    baseURL: config.baseUrl.replace(/\/+$/, ''),
    apiKey: config.apiKey,
  });
  return provider.chatModel(config.model);
}

/**
 * AI SDK v7 不允许 messages 里携带 system 角色（报 Invalid prompt），须拆到 instructions 顶层参数。
 * 消费方仍按 [system, user] 构造消息，由 gateway 统一拆分（多条 system 拼接）。
 */
function splitInstructions(messages: LlmMessage[]): { instructions?: string; messages: LlmMessage[] } {
  const systemParts: string[] = [];
  const rest: LlmMessage[] = [];
  for (const m of messages) {
    if (m.role === 'system') systemParts.push(m.content);
    else rest.push(m);
  }
  return { instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined, messages: rest };
}

export class LlmGateway implements LlmChat {
  constructor(private readonly getSetting: (key: string) => string | null) {}

  /** 配置来自 config/ayaka.yaml 的 ai.*（getter 由入口注入）；缺 key 返回 null。 */
  config(): LlmConfig | null {
    const baseUrl = this.getSetting('ai.base_url')?.trim() || 'https://api.deepseek.com/v1';
    const apiKey = this.getSetting('ai.api_key')?.trim() ?? '';
    const model = this.getSetting('ai.model')?.trim() || 'default';
    if (!apiKey) return null;
    return { baseUrl, apiKey, model };
  }

  /** 按当前配置创建 OpenAI 兼容 provider 的模型实例；可覆盖 model ID。 */
  private model(override?: string) {
    const config = this.config();
    if (!config) {
      throw new Error('未配置 LLM：请设置 config/ayaka.yaml 的 ai.base_url / ai.api_key / ai.model');
    }
    return createLlmModel({ ...config, model: override?.trim() || config.model });
  }

  /** 单次对话补全，返回 assistant 文本内容。网络错误/5xx 由 SDK 重试一次（maxRetries=1）。 */
  async chat(messages: LlmMessage[], options: LlmChatOptions = {}): Promise<string> {
    const { instructions, messages: msgs } = splitInstructions(messages);
    const thinking = options.thinking ?? 'disabled';
    const request = (mode: 'disabled' | 'enabled') => {
      const providerOptions = thinkingProviderOptions(mode);
      return generateText({
        model: this.model(options.model),
        instructions,
        messages: msgs,
        temperature: options.temperature ?? 0.2,
        maxRetries: 1,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    };
    try {
      const result = await request(thinking);
      options.onUsage?.(toUsage(result.usage));
      return result.text;
    } catch (error) {
      // 非 DeepSeek 端点可能不认识 thinking 字段：去掉该字段再试一次。
      if (thinking === 'enabled' || !isUnsupportedThinkingOptionError(error)) throw error;
      const result = await request('enabled');
      options.onUsage?.(toUsage(result.usage));
      return result.text;
    }
  }

  /**
   * 结构化输出：schema 作为唯一工具的入参，tool_choice=required 强制模型调用，
   * 入参由 SDK 按 schema 校验解析。部分 OpenAI 兼容部署的 response_format 不被模型遵守，tool calling 更可靠。
   *
   * 思考模型（DeepSeek V4）在 thinking 模式下拒绝 required：先关闭 thinking；
   * 端点不识别 thinking 或仍拒绝时，依次降级为「无 thinking 参数 + required」与「auto」。
   */
  async complete<S extends z.ZodType>(schema: S, messages: LlmMessage[], options: LlmChatOptions = {}): Promise<z.output<S>> {
    const { instructions, messages: msgs } = splitInstructions(messages);
    const emit = tool({ description: '提交结构化结果', inputSchema: schema });
    const model = this.model(options.model);
    const timeout = () => AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const request = (input: {
      toolChoice: 'required' | 'auto';
      disableThinking: boolean;
      forceToolInstruction?: boolean;
    }) => {
      const providerOptions = thinkingProviderOptions(
        input.disableThinking ? 'disabled' : 'enabled',
      );
      return generateText({
        model,
        instructions:
          input.forceToolInstruction === true
            ? [instructions, '必须调用 emit 工具提交结构化结果。'].filter(Boolean).join('\n\n')
            : instructions,
        messages: msgs,
        tools: { emit },
        toolChoice: input.toolChoice,
        temperature: options.temperature ?? 0.2,
        maxRetries: 1,
        ...(providerOptions ? { providerOptions } : {}),
        abortSignal: timeout(),
      });
    };
    const pick = (result: Awaited<ReturnType<typeof request>>): z.output<S> => {
      options.onUsage?.(toUsage(result.usage));
      const call = result.toolCalls.find((c) => c.toolName === 'emit');
      if (!call) throw new Error('LLM 未返回结构化结果');
      return call.input as z.output<S>;
    };

    try {
      return pick(await request({ toolChoice: 'required', disableThinking: true }));
    } catch (error) {
      if (!isThinkingToolChoiceError(error) && !isUnsupportedThinkingOptionError(error)) throw error;
    }
    try {
      return pick(await request({ toolChoice: 'required', disableThinking: false }));
    } catch (error) {
      if (!isThinkingToolChoiceError(error)) throw error;
    }
    return pick(
      await request({ toolChoice: 'auto', disableThinking: true, forceToolInstruction: true }),
    );
  }
}
