/**
 * 工具注入：允许应用把额外 ToolSpec / ToolProvider 合并进内置工具。
 * Provider 的工具统一加 `<providerId>__` 前缀，避免和内置工具/其他 provider 撞名；
 * 最终 id 仍必须满足 provider 的工具名限制。
 */
import { assertToolId, TOOL_ID_PATTERN, type ToolSpec } from './tool.js';

export interface AgentToolProvider {
  /** provider 命名空间（字母/数字/下划线/连字符）。 */
  id: string;
  tools: ToolSpec[];
}

export type AgentToolInjection = Array<ToolSpec | AgentToolProvider>;

const NAMESPACE_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

function isProvider(value: ToolSpec | AgentToolProvider): value is AgentToolProvider {
  return Array.isArray((value as AgentToolProvider).tools);
}

/** 合并内置工具与注入工具，重复 id 直接抛错（配置错误应尽早暴露）。 */
export function resolveToolSpecs(
  builtins: ToolSpec[],
  injected: AgentToolInjection = [],
): ToolSpec[] {
  const out: ToolSpec[] = [];
  const origins = new Map<string, string>();
  const add = (spec: ToolSpec, origin: string): void => {
    assertToolId(spec.id);
    const previous = origins.get(spec.id);
    if (previous) {
      throw new Error(`Agent 工具 id 冲突: ${spec.id}（${previous} 与 ${origin}）`);
    }
    origins.set(spec.id, origin);
    out.push(spec);
  };

  for (const spec of builtins) add(spec, 'builtin');
  for (const entry of injected) {
    if (isProvider(entry)) {
      if (!NAMESPACE_PATTERN.test(entry.id)) {
        throw new Error(
          `Agent 工具 provider id 非法: ${JSON.stringify(entry.id)}（只允许字母/数字/下划线/连字符，1-32 字符）`,
        );
      }
      for (const spec of entry.tools) {
        const id = `${entry.id}__${spec.id}`;
        if (!TOOL_ID_PATTERN.test(id)) {
          throw new Error(`Agent provider ${entry.id} 的工具 id 合成后非法: ${id}`);
        }
        add({ ...spec, id }, `provider:${entry.id}`);
      }
      continue;
    }
    add(entry, 'injected');
  }
  return out;
}
