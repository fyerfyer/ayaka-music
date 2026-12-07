/**
 * OpenAI-compatible 模型信息探测：部分服务在 GET /models 里返回 context_length /
 * max_model_len / max_input_tokens 等字段；协议本身不保证，所以所有失败都静默降级。
 * 结果按 baseUrl+model 缓存（含 null 负缓存），避免每次对话都探测。
 */
import type { LlmConfig } from './gateway.js';

export interface ModelContextInfo {
  contextWindow: number | null;
  source: 'provider' | 'none';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function nested(source: unknown, key: string): unknown {
  return isRecord(source) ? source[key] : undefined;
}

/** 从模型列表响应中解析指定模型的上下文窗口；纯函数，便于用 fixture 单测。 */
export function parseModelContextWindow(body: unknown, modelId: string): number | null {
  const entries = Array.isArray(body)
    ? body
    : isRecord(body) && Array.isArray(body.data)
      ? body.data
      : isRecord(body) && Array.isArray(body.models)
        ? body.models
        : [];
  const target = entries.find((entry) => isRecord(entry) && entry.id === modelId);
  if (!isRecord(target)) return null;

  const candidates: unknown[] = [
    target.context_length,
    target.context_window,
    target.max_context_tokens,
    target.max_input_tokens,
    target.max_model_len,
    nested(target.top_provider, 'context_length'),
    nested(target.limits, 'context_window'),
    nested(target.meta, 'context_length'),
    nested(target.metadata, 'context_length'),
  ];
  for (const candidate of candidates) {
    const value = positiveInt(candidate);
    if (value) return value;
  }
  return null;
}

export class ModelInfoCache {
  private readonly cache = new Map<string, { at: number; value: number | null }>();

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 10 * 60 * 1000,
  ) {}

  async contextWindow(config: LlmConfig): Promise<number | null> {
    const key = `${config.baseUrl.replace(/\/+$/, '')}|${config.model}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;

    let value: number | null = null;
    try {
      const response = await this.fetchFn(`${config.baseUrl.replace(/\/+$/, '')}/models`, {
        headers: { authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(3_000),
      });
      if (response.ok) value = parseModelContextWindow(await response.json(), config.model);
    } catch {
      // 网络/超时/非 JSON：全部降级为未知，不影响对话
    }
    this.cache.set(key, { at: this.now(), value });
    return value;
  }

  clear(): void {
    this.cache.clear();
  }
}
