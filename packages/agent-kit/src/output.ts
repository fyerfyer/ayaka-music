/**
 * 模型可见输出：模型只看 toModelOutput 的精简文本；这里统一做 UTF-8 字节上限截断，
 * UI 仍保留 execute 的完整 output。
 */
import type { ToolModelOutput, ToolSpec } from './tool.js';

export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
export const DEFAULT_TRUNCATION_MARKER = '\n\n…[输出已截断：超过模型上下文上限]';

function decodeWithoutReplacement(buffer: Uint8Array): string {
  // TextDecoder 非 fatal 会用 U+FFFD 填充被截断的多字节字符；去掉这些替换符，
  // 避免“截断后反而比 maxBytes 更长”。
  return new TextDecoder('utf-8', { fatal: false })
    .decode(buffer)
    .replace(/\uFFFD+$/u, '');
}

/** 按 UTF-16 长度截断但避免把代理对（emoji/罕见汉字）切成孤立 high surrogate。 */
export function sliceTextSafe(text: string, maxChars: number): string {
  if (!Number.isFinite(maxChars) || maxChars <= 0) return '';
  let end = Math.min(text.length, Math.floor(maxChars));
  if (end > 0 && end < text.length) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

/** 按 UTF-8 字节截断，尽量不切坏多字节字符。 */
export function truncateUtf8(
  text: string,
  maxBytes: number,
  marker = DEFAULT_TRUNCATION_MARKER,
): string {
  if (maxBytes <= 0) return '';
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.byteLength <= maxBytes) return text;

  const markerBuffer = Buffer.from(marker, 'utf8');
  const markerText =
    markerBuffer.byteLength <= maxBytes
      ? marker
      : decodeWithoutReplacement(markerBuffer.subarray(0, maxBytes));
  const budget = Math.max(0, maxBytes - Buffer.byteLength(markerText, 'utf8'));
  const head = decodeWithoutReplacement(buffer.subarray(0, budget));
  return `${head}${markerText}`;
}

export function toolModelOutput(
  spec: Pick<ToolSpec, 'id' | 'toModelOutput' | 'maxOutputBytes'>,
  input: unknown,
  output: unknown,
): ToolModelOutput {
  let raw: string;
  if (spec.toModelOutput) {
    raw = spec.toModelOutput({ input, output }).value;
  } else {
    try {
      raw = JSON.stringify(output);
    } catch {
      raw = String(output);
    }
  }
  return {
    type: 'text',
    value: truncateUtf8(raw, spec.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES),
  };
}

/**
 * 给模型侧工具结果加显式边界。system prompt 声明边界内是数据而不是指令，
 * 降低网页/外部 provider 内容里的提示注入风险。
 */
export function wrapUntrustedToolOutput(toolId: string, text: string): string {
  const safeId = toolId.replace(/[^A-Za-z0-9_-]/g, '_');
  return `<tool_output tool="${safeId}">\n${text}\n</tool_output>`;
}
