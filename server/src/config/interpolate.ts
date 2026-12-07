import { isMap, isScalar, isSeq, type Document } from 'yaml';

/**
 * 配置插值：只处理 YAML 标量值（不碰 key / 注释），语法对齐 Docker Compose 的常用子集：
 * - `${VAR}`：未设置时为空串
 * - `${VAR:-default}`：未设置或为空串时用 default
 * - `${VAR-default}`：仅未设置时用 default
 * - `${VAR:?message}` / `${VAR?message}`：未设置（或为空串）时报错
 * - `$$`：转义为字面量 `$`
 *
 * default/message 里不支持嵌套 `${}`（遇到第一个 `}` 结束）；需要嵌套时拆成多个标量。
 */
export class ConfigInterpolationError extends Error {}

export interface InterpolationResult {
  /** YAML 路径（如 ai.api_key）→ 引用到的环境变量名（按出现顺序去重） */
  varsByPath: Map<string, string[]>;
}

interface Interpolated {
  value: string;
  vars: string[];
}

const VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function interpolateString(
  input: string,
  env: NodeJS.ProcessEnv = process.env,
  pathLabel = '',
): Interpolated {
  const vars: string[] = [];
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (ch !== '$') {
      out += ch;
      continue;
    }
    const next = input[i + 1];
    if (next === '$') {
      out += '$';
      i++;
      continue;
    }
    if (next !== '{') {
      out += ch;
      continue;
    }
    const end = input.indexOf('}', i + 2);
    if (end === -1) {
      throw new ConfigInterpolationError(`配置插值未闭合（${pathLabel || '根节点'}）: ${input}`);
    }
    const expr = input.slice(i + 2, end);
    const resolved = resolveExpression(expr, env, pathLabel);
    vars.push(resolved.varName);
    out += resolved.value;
    i = end;
  }
  return { value: out, vars: [...new Set(vars)] };
}

function resolveExpression(
  expr: string,
  env: NodeJS.ProcessEnv,
  pathLabel: string,
): { value: string; varName: string } {
  // 按最长运算符优先匹配：:- / - / :? / ?
  let op: ':-' | '-' | ':?' | '?' | null = null;
  let opIndex = -1;
  for (const candidate of [':-', ':?', '-', '?'] as const) {
    const idx = expr.indexOf(candidate);
    if (idx > 0 && (opIndex === -1 || idx < opIndex)) {
      op = candidate;
      opIndex = idx;
    }
  }
  const name = (op ? expr.slice(0, opIndex) : expr).trim();
  if (!VAR_RE.test(name)) {
    throw new ConfigInterpolationError(
      `配置插值变量名非法（${pathLabel || '根节点'}）: \${${expr}}`,
    );
  }
  const raw = env[name];
  const arg = op ? expr.slice(opIndex + op.length) : '';
  switch (op) {
    case ':-':
      return { value: raw !== undefined && raw !== '' ? raw : arg, varName: name };
    case '-':
      return { value: raw !== undefined ? raw : arg, varName: name };
    case ':?':
      if (raw === undefined || raw === '') {
        throw new ConfigInterpolationError(
          `${arg.trim() || `环境变量 ${name} 未设置`}（${pathLabel || '根节点'}）`,
        );
      }
      return { value: raw, varName: name };
    case '?':
      if (raw === undefined) {
        throw new ConfigInterpolationError(
          `${arg.trim() || `环境变量 ${name} 未设置`}（${pathLabel || '根节点'}）`,
        );
      }
      return { value: raw, varName: name };
    default:
      return { value: raw ?? '', varName: name };
  }
}

/**
 * 遍历 YAML Document 并就地替换标量值。只走 value / 数组元素，不碰 map key 和注释。
 * 返回每个路径引用的环境变量，供设置页显示“来自环境变量”而无需回显密钥。
 */
export function interpolateDocument(
  doc: Document,
  env: NodeJS.ProcessEnv = process.env,
): InterpolationResult {
  const varsByPath = new Map<string, string[]>();

  const walk = (node: unknown, pathParts: string[]): void => {
    if (isScalar(node)) {
      if (typeof node.value === 'string') {
        const label = pathParts.join('.');
        const result = interpolateString(node.value, env, label);
        if (result.vars.length > 0) varsByPath.set(label, result.vars);
        node.value = result.value;
      }
      return;
    }
    if (isMap(node)) {
      for (const pair of node.items) {
        if (isScalar(pair.key) && typeof pair.key.value === 'string') {
          walk(pair.value, [...pathParts, pair.key.value]);
        }
      }
      return;
    }
    if (isSeq(node)) {
      node.items.forEach((item, index) => walk(item, [...pathParts, String(index)]));
    }
  };

  if (doc.contents) walk(doc.contents, []);
  return { varsByPath };
}
