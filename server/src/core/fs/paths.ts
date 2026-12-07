/**
 * 路径边界判断：文件操作（下载产物、本地曲目）必须限制在配置目录内。
 *
 * 只做 string 前缀比较不够：`downloads/link -> /etc` 这类符号链接会让
 * `path.resolve` 看起来仍在目录内。默认对已存在的最深祖先做 realpath，
 * 再把尚不存在的尾部拼回去，兼顾“目标文件还没生成”的场景。
 */
import fs from 'node:fs';
import path from 'node:path';

export interface PathInsideOptions {
  /** 默认 true；关闭后只做归一化前缀判断（测试/性能敏感路径用）。 */
  realpath?: boolean;
}

/** 对最深的已存在祖先做 realpath；不存在的尾部原样拼接。 */
function resolveReal(target: string): string {
  const absolute = path.resolve(target);
  let current = absolute;
  const missing: string[] = [];
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      if (missing.length === 0) return real;
      return path.join(real, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return absolute;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function resolved(value: string, options: PathInsideOptions): string {
  return options.realpath === false ? path.resolve(value) : resolveReal(value);
}

/** target 等于 root 或位于 root 之下（含符号链接解析）。 */
export function isPathInside(
  target: string,
  root: string,
  options: PathInsideOptions = {},
): boolean {
  if (!target.trim() || !root.trim()) return false;
  const base = resolved(root, options);
  const candidate = resolved(target, options);
  return candidate === base || candidate.startsWith(base + path.sep);
}

/** 越界时抛错；调用方负责决定 HTTP 状态码/错误文案。 */
export function assertPathInside(
  target: string,
  root: string,
  message = '路径超出允许目录',
  options: PathInsideOptions = {},
): void {
  if (!isPathInside(target, root, options)) {
    throw new Error(`${message}: ${target}`);
  }
}
