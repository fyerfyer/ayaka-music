import os from 'node:os';
import path from 'node:path';

/** 展开 `~` / `~/x`；其余原样返回。 */
export function expandHome(input: string): string {
  if (input === '~') return os.homedir();
  if (input.startsWith('~/')) return path.join(os.homedir(), input.slice(2));
  return input;
}

/** 路径字段：展开 `~`，相对路径按配置文件所在目录解析。 */
export function resolvePath(input: string, baseDir: string): string {
  const expanded = expandHome(input);
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(baseDir, expanded);
}

/** 命令字段（mpv / yt-dlp / python 等）：只展开 `~`，相对命令交给 PATH/调用方。 */
export function resolveCommand(input: string): string {
  return expandHome(input);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
