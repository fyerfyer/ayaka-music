/** 本地目录遍历：只读、跳过隐藏目录/系统垃圾/符号链接，按 realpath 去重。 */
import fsp from 'node:fs/promises';
import path from 'node:path';

export const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.ogg',
  '.oga',
  '.opus',
  '.wav',
  '.aiff',
  '.aif',
  '.wv',
  '.ape',
  '.wma',
  '.mpc',
]);

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.svn',
  '@eadir',
  '#recycle',
  '.trash',
  '.trash-1000',
  'lost+found',
]);

function shouldSkipDir(name: string): boolean {
  return name.startsWith('.') || SKIP_DIR_NAMES.has(name.toLowerCase());
}

export interface WalkResult {
  files: string[];
  errors: string[];
}

export async function walkAudioFiles(roots: readonly string[]): Promise<WalkResult> {
  const files: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  const visit = async (dir: string): Promise<void> => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push(`${dir}: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!shouldSkipDir(entry.name)) await visit(full);
        continue;
      }
      if (!entry.isFile() || !AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
      try {
        const real = await fsp.realpath(full);
        if (seen.has(real)) continue;
        seen.add(real);
        files.push(real);
      } catch {
        // 文件在遍历期间消失：跳过，扫描结束后的 missing 标记会处理
      }
    }
  };

  for (const root of roots) {
    try {
      const stat = await fsp.stat(root);
      if (!stat.isDirectory()) {
        errors.push(`${root}: 不是目录`);
        continue;
      }
      await visit(await fsp.realpath(root));
    } catch (err) {
      errors.push(`${root}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { files, errors };
}

/** 路径是否在某个根目录内（realpath 之后比较，防符号链接逃逸）。 */
export function isPathInside(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
