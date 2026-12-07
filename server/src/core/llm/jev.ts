/**
 * Jev（TypeSafe System One）决策模型客户端：应用内所有 Jev 调用的唯一入口。
 * 端点/密钥/模型/超时来自 config/ayaka.yaml 的 search.judge.*，换服务商无需改代码；
 * 本文件只保留配置解析、请求发送与响应解析，判定规则留在各业务 judge。
 * 请求经 curl 发出以继承 https_proxy（Node fetch 不读取代理环境变量）。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_JEV_MODEL = 'jev-1.14.0';
export const DEFAULT_JEV_TIMEOUT_MS = 20_000;

export interface JevConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

/** questions 的取值：当前端点支持 boolean / choice / score。 */
export type JevQuestion =
  | { type: 'boolean'; instructions: string }
  | { type: 'choice'; instructions: string; criteria: Record<string, string> }
  | { type: 'score'; instructions: string; criteria: Record<string, string> };

export interface JevBooleanAnswer {
  type: 'boolean';
  probability: number;
}

export interface JevChoiceAnswer {
  type: 'choice';
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface JevScoreAnswer {
  type: 'score';
  score: number;
  probabilities: Record<string, number>;
}

export type JevAnswer = JevBooleanAnswer | JevChoiceAnswer | JevScoreAnswer;

export interface JevEvaluateResult {
  answers: Record<string, JevAnswer>;
  model?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

export interface JevRequestOptions {
  /** 预算到点/用户取消时中止子进程；不传则只受 timeoutMs 约束。 */
  signal?: AbortSignal;
}

/** 消费方依赖的最小接口（单测可注入替身）。 */
export interface JevEvaluator {
  evaluate(
    state: string,
    questions: Record<string, JevQuestion>,
    options?: JevRequestOptions,
  ): Promise<JevEvaluateResult>;
  /** 真实客户端用于区分不同端点/模型的本地熔断；测试替身不提供时不做熔断。 */
  readonly circuitKey?: string;
}

export interface JevSettings {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

/** 配置来自 search.judge.*；缺 key 或端点返回 null（不内置厂商端点）。 */
export function resolveJevConfig(settings: JevSettings): JevConfig | null {
  const apiKey = settings.apiKey.trim();
  const baseUrl = settings.baseUrl?.trim() ?? '';
  if (!apiKey || !baseUrl) return null;
  return {
    baseUrl,
    apiKey,
    model: settings.model?.trim() || DEFAULT_JEV_MODEL,
    timeoutMs:
      settings.timeoutMs !== undefined &&
      Number.isInteger(settings.timeoutMs) &&
      settings.timeoutMs > 0
        ? settings.timeoutMs
        : DEFAULT_JEV_TIMEOUT_MS,
  };
}

/** 解析响应体：网关的错误可能带 5xx 但仍是合法 JSON，统一抛出 message。 */
export function parseJevResponse(stdout: string): JevEvaluateResult {
  let body: { answers?: Record<string, JevAnswer>; model?: string; usage?: JevEvaluateResult['usage']; error?: { message?: string; code?: string } };
  try {
    body = JSON.parse(stdout);
  } catch {
    throw new Error('jev 响应解析失败');
  }
  if (body.error) throw new Error(body.error.message ?? body.error.code ?? 'jev 返回错误');
  return { answers: body.answers ?? {}, model: body.model, usage: body.usage };
}

export class JevClient implements JevEvaluator {
  readonly circuitKey: string;

  constructor(private readonly config: JevConfig) {
    this.circuitKey = `${config.baseUrl}|${config.model}`;
  }

  /**
   * 请求体走 stdin（`--data-binary @-`）而不是 argv；Authorization 头通过
   * 0600 临时 curl config 传入，避免 API Key 出现在 `ps`/错误输出里。
   * 预算到点时通过 signal 直接杀掉 curl，不再让旧请求在后台挂 20s 后才报错。
   */
  evaluate(
    state: string,
    questions: Record<string, JevQuestion>,
    options: JevRequestOptions = {},
  ): Promise<JevEvaluateResult> {
    const payload = JSON.stringify({ model: this.config.model, state, questions });
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-jev-'));
    const configPath = path.join(configDir, 'curl.conf');
    const headers = ['Content-Type: application/json'];
    if (this.config.apiKey) headers.unshift(`Authorization: Bearer ${this.config.apiKey}`);
    fs.writeFileSync(
      configPath,
      headers.map((header) => `header = ${JSON.stringify(header)}`).join('\n'),
      { mode: 0o600 },
    );
    const cleanup = (): void => {
      try {
        fs.rmSync(configDir, { recursive: true, force: true });
      } catch {
        // 临时目录清理失败不影响请求结果。
      }
    };
    return new Promise((resolve, reject) => {
      const child = spawn(
        'curl',
        [
          '-sS', '--max-time', String(this.config.timeoutMs / 1000),
          '-X', 'POST', this.config.baseUrl,
          '--config', configPath,
          '--data-binary', '@-',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let stdout = '';
      let stderr = '';
      let finished = false;
      const limit = 4 * 1024 * 1024;

      const settle = (fn: () => void): void => {
        if (finished) return;
        finished = true;
        cleanup();
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        fn();
      };
      const kill = (): void => {
        if (!child.killed) child.kill('SIGTERM');
      };
      const onAbort = (): void => {
        kill();
        settle(() => reject(new Error('jev 请求已取消')));
      };
      const timer = setTimeout(() => {
        kill();
        settle(() => reject(new Error(`jev 请求超时（${this.config.timeoutMs}ms）`)));
      }, this.config.timeoutMs);

      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (stdout.length < limit) stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < limit) stderr += chunk.toString();
      });
      child.on('error', (err) => {
        settle(() => reject(new Error(`jev 请求失败: ${err.message}`)));
      });
      child.on('close', (code, signal) => {
        settle(() => {
          if (signal === 'SIGTERM' && options.signal?.aborted) {
            reject(new Error('jev 请求已取消'));
            return;
          }
          if (code !== 0) {
            // 只保留 curl 的 stderr（超时/代理/DNS 等），绝不回显完整 argv（含 Bearer Key）
            const detail = stderr.trim().slice(-500) || `curl 退出码 ${code ?? 'null'}`;
            reject(new Error(`jev 请求失败: ${detail}`));
            return;
          }
          try {
            resolve(parseJevResponse(stdout));
          } catch (parseErr) {
            reject(parseErr instanceof Error ? parseErr : new Error(String(parseErr)));
          }
        });
      });
      child.stdin?.end(payload);
    });
  }
}

/** 按当前配置创建客户端；未配置 key 返回 null。 */
export function createJevClient(settings: JevSettings): JevClient | null {
  const config = resolveJevConfig(settings);
  return config ? new JevClient(config) : null;
}
