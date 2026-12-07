import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { assertPathInside } from '../fs/paths.js';

/** 下载配置：来自 YAML downloads.*（设置页写同一份 YAML）。 */
export interface DownloadOptions {
  /** 下载根目录 */
  dir: string;
  /** 相对路径模板（不含扩展名），可用变量：{platform} {artist} {title} */
  template: string;
  /** 目标音频格式（mp3 / m4a / flac …） */
  format: string;
  /** 音质参数（yt-dlp --audio-quality，如 320K） */
  quality: string;
}

/** 文件名清洗：非法字符（含控制字符）替换为下划线，去首尾点号，限长。 */
export function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|\p{C}]+/gu, '_')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 200);
  return cleaned || 'untitled';
}

/** 渲染 `{var}` 模板；未知变量原样保留。 */
export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
}

/** 扩展名清洗：只留字母数字和 . + -，剥前导点——含路径分隔符会逃逸出下载目录。 */
export function sanitizeFormat(format: string): string {
  return format.replace(/[^\w.+-]/g, '').replace(/^\.+/, '') || 'mp3';
}

/**
 * 模板只能生成 downloads.dir 下的相对路径：绝对路径、盘符和任何 `..` 段都直接拒绝。
 * 变量本身已经过 sanitizeFileName，不会带路径分隔符；这里防的是用户模板。
 */
export function validateDownloadTemplate(template: string): void {
  const trimmed = template.trim();
  if (!trimmed) throw new Error('下载路径模板不能为空');
  if (path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    throw new Error('下载路径模板必须是相对路径');
  }
  const segments = trimmed.replace(/\\/g, '/').split('/');
  if (segments.some((segment) => segment === '..')) {
    throw new Error('下载路径模板不能包含 ".."');
  }
}

/**
 * 按模板生成目标文件路径（含扩展名）。
 * format 是用户设置项，只允许安全扩展名字符；模板越界/符号链接逃逸都会被拒绝。
 */
export function buildTargetPath(item: MusicItem, opts: DownloadOptions): string {
  validateDownloadTemplate(opts.template);
  const vars: Record<string, string> = {
    platform: sanitizeFileName(item.platform),
    artist: sanitizeFileName(item.artist || 'unknown'),
    title: sanitizeFileName(item.title),
  };
  const rel = renderTemplate(opts.template, vars);
  const target = path.join(opts.dir, `${rel}.${sanitizeFormat(opts.format)}`);
  assertPathInside(target, opts.dir, '下载路径模板超出下载目录');
  return target;
}

export interface YtDlpProgress {
  status: 'downloading' | 'finished';
  percent: number | null;
  totalBytes: number | null;
  speed: number | null;
}

/** 解析 yt-dlp `--progress-template "%(progress)json"` 的输出行为 JSON 进度。 */
export function parseYtDlpLine(line: string): YtDlpProgress | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(t) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (obj.status === 'downloading') {
    const percentStr = String(obj._percent_str ?? '').replace(/[^0-9.]/g, '');
    const percent = percentStr ? Number(percentStr) / 100 : null;
    const total = (obj.total_bytes ?? obj.total_bytes_estimate ?? null) as number | null;
    const speed = (obj.speed ?? null) as number | null;
    return {
      status: 'downloading',
      percent: percent !== null && Number.isFinite(percent) ? Math.min(1, percent) : null,
      totalBytes: typeof total === 'number' ? total : null,
      speed: typeof speed === 'number' ? speed : null,
    };
  }
  if (obj.status === 'finished') {
    return { status: 'finished', percent: 1, totalBytes: null, speed: null };
  }
  return null;
}

/** 组装 yt-dlp 参数：提取音频转目标格式，输出到 <targetNoExt>.%(ext)s。 */
export function buildYtDlpArgs(sourceUrl: string, targetNoExt: string, opts: DownloadOptions): string[] {
  return [
    '--no-playlist',
    '--newline',
    '--progress-template',
    '%(progress)json',
    '-x',
    '--audio-format',
    opts.format,
    '--audio-quality',
    opts.quality,
    '-o',
    `${targetNoExt}.%(ext)s`,
    '--',
    sourceUrl,
  ];
}
