/**
 * Skills：Agent Skills 目录格式（一个 Skill 一个目录，必须有 SKILL.md）。
 *
 * 目录扫描保持 flat：只读 skills 根目录的直接子目录；references/、scripts/、assets/
 * 都是 Skill 的附带资源，不参与 Skill 发现。逻辑层级用 frontmatter `parent` 表达。
 *
 * 安全边界：
 * - SKILL.md 与 references 正文都有字节上限（默认 64KB），超限截断并带标记；
 * - getReference 用 realpath 校验最终文件仍在 skill 目录内，阻止 symlink 逃逸。
 */
import fs from 'node:fs';
import path from 'node:path';

const SKILL_FILE = 'SKILL.md';
const REFERENCE_DIR = 'references';
const SCRIPT_DIR = 'scripts';
export const DEFAULT_MAX_SKILL_BYTES = 64 * 1024;
export const DEFAULT_MAX_REFERENCE_BYTES = 64 * 1024;

export interface SkillLogger {
  warn(obj: Record<string, unknown>, message: string): void;
  debug(obj: Record<string, unknown>, message: string): void;
}

const noopLogger: SkillLogger = {
  warn: () => undefined,
  debug: () => undefined,
};

export interface SkillReference {
  /** 相对 skill 目录的路径，如 references/recency.md */
  path: string;
  /** 展示名（文件名，去掉扩展名） */
  title: string;
}

export interface SkillScript {
  /** 相对 skill 目录的路径，如 scripts/analyze_track.py */
  path: string;
  /** 展示名（文件名，含扩展名） */
  title: string;
}

export interface Skill {
  name: string;
  description: string;
  /** SKILL.md 正文；加载时已读入，但只有 load_skill 时才进入模型上下文。 */
  content: string;
  file: string;
  /** Skill 目录；旧格式顶层 .md 时为 undefined */
  dir?: string;
  /** 逻辑父 Skill；根 Skill 缺省 */
  parent?: string;
  references: SkillReference[];
  /** scripts/ 下的可执行脚本；只展示，不自动执行。 */
  scripts: SkillScript[];
}

export interface SkillLoadOptions {
  logger?: SkillLogger;
  maxSkillBytes?: number;
  maxReferenceBytes?: number;
}

function truncationMarker(originalBytes: number, maxBytes: number): string {
  return `\n\n[内容已截断：原文 ${originalBytes} 字节，仅显示前 ${maxBytes} 字节]`;
}

function readCappedText(file: string, maxBytes: number): { text: string; truncated: boolean } {
  const buffer = fs.readFileSync(file);
  if (buffer.byteLength <= maxBytes) return { text: buffer.toString('utf8'), truncated: false };
  const text = buffer.subarray(0, maxBytes).toString('utf8');
  return { text: `${text}${truncationMarker(buffer.byteLength, maxBytes)}`, truncated: true };
}

function parseFrontmatter(raw: string): {
  meta: Record<string, string>;
  content: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const meta: Record<string, string> = {};
  let content = raw;
  if (match) {
    content = match[2] ?? '';
    for (const line of (match[1] ?? '').split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return { meta, content: content.trim() };
}

/** 解析 frontmatter；缺 name/description 时用文件名兜底（保证手写 md 不会让启动失败）。 */
export function parseSkillMarkdown(raw: string, file = 'skill.md'): Skill {
  const { meta, content } = parseFrontmatter(raw);
  return {
    name: meta.name || path.basename(file, path.extname(file)),
    description: meta.description || '',
    content,
    file,
    ...(meta.parent ? { parent: meta.parent } : {}),
    references: [],
    scripts: [],
  };
}

function readReferences(dir: string): SkillReference[] {
  const refDir = path.join(dir, REFERENCE_DIR);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(refDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.toLowerCase().endsWith('.md') &&
        entry.name !== SKILL_FILE,
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      path: `${REFERENCE_DIR}/${entry.name}`,
      title: path.basename(entry.name, path.extname(entry.name)),
    }));
}

function readScripts(dir: string): SkillScript[] {
  const scriptDir = path.join(dir, SCRIPT_DIR);
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(scriptDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => ({
      path: `${SCRIPT_DIR}/${entry.name}`,
      title: entry.name,
    }));
}

function loadSkillDirectory(
  dir: string,
  options: Required<Pick<SkillLoadOptions, 'maxSkillBytes'>> & SkillLoadOptions,
): Skill | null {
  const file = path.join(dir, SKILL_FILE);
  let raw: string;
  try {
    raw = readCappedText(file, options.maxSkillBytes).text;
  } catch {
    return null;
  }
  const parsed = parseFrontmatter(raw);
  const fallbackName = path.basename(dir);
  return {
    name: parsed.meta.name || fallbackName,
    description: parsed.meta.description || '',
    content: parsed.content,
    file,
    dir,
    ...(parsed.meta.parent ? { parent: parsed.meta.parent } : {}),
    references: readReferences(dir),
    scripts: readScripts(dir),
  };
}

function loadLegacyFile(file: string, maxBytes: number): Skill {
  const raw = readCappedText(file, maxBytes).text;
  const parsed = parseFrontmatter(raw);
  return {
    name: parsed.meta.name || path.basename(file, path.extname(file)),
    description: parsed.meta.description || '',
    content: parsed.content,
    file,
    ...(parsed.meta.parent ? { parent: parsed.meta.parent } : {}),
    references: [],
    scripts: [],
  };
}

/** 扫描一个 skills 根目录：直接子目录（SKILL.md）+ 旧格式顶层 .md。不递归。 */
function loadSkillsFromDir(
  root: string,
  options: Required<Pick<SkillLoadOptions, 'maxSkillBytes'>> & SkillLoadOptions,
): Skill[] {
  const log = options.logger ?? noopLogger;
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    log.warn({ err, dir: root }, 'skills 目录不可读，跳过');
    return [];
  }
  const skills: Skill[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (entry.isDirectory()) {
      const skill = loadSkillDirectory(path.join(root, entry.name), options);
      if (skill) skills.push(skill);
      continue;
    }
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    // README 是目录说明，不是技能；旧格式技能文件保持兼容。
    if (entry.name.toLowerCase() === 'readme.md' || entry.name.startsWith('_')) continue;
    try {
      skills.push(loadLegacyFile(path.join(root, entry.name), options.maxSkillBytes));
    } catch (err) {
      log.warn({ err, file: entry.name }, 'skill 读取失败，跳过');
    }
  }
  return skills;
}

function isInside(root: string, target: string): boolean {
  return target === root || target.startsWith(`${root}${path.sep}`);
}

export class SkillRegistry {
  private readonly byName = new Map<string, Skill>();
  private readonly maxReferenceBytes: number;

  constructor(
    readonly skills: Skill[],
    options: Pick<SkillLoadOptions, 'maxReferenceBytes'> = {},
  ) {
    for (const skill of skills) this.byName.set(skill.name, skill);
    this.maxReferenceBytes = options.maxReferenceBytes ?? DEFAULT_MAX_REFERENCE_BYTES;
  }

  list(): Array<Pick<Skill, 'name' | 'description' | 'parent'>> {
    return this.skills.map(({ name, description, parent }) => ({
      name,
      description,
      ...(parent ? { parent } : {}),
    }));
  }

  roots(): Array<Pick<Skill, 'name' | 'description' | 'parent'>> {
    return this.list().filter((skill) => !skill.parent);
  }

  childrenOf(name: string): Array<Pick<Skill, 'name' | 'description' | 'parent'>> {
    return this.list().filter((skill) => skill.parent === name);
  }

  get(name: string): Skill | null {
    return this.byName.get(name) ?? null;
  }

  /** 读取 skill 目录内 references/*.md；realpath 包含检查（symlink 安全）与大小上限。 */
  getReference(name: string, file: string): { content: string } | { error: string } {
    const skill = this.get(name);
    if (!skill) return { error: `未知 skill: ${name}` };
    if (!skill.dir) return { error: `skill ${name} 没有 references 目录` };
    if (!file.startsWith(`${REFERENCE_DIR}/`) || file.includes('..') || path.isAbsolute(file)) {
      return { error: 'file 必须是 references/ 下的相对路径' };
    }
    const resolved = path.resolve(skill.dir, file);
    let root: string;
    let target: string;
    try {
      root = fs.realpathSync(skill.dir);
      target = fs.realpathSync(resolved);
    } catch {
      return { error: `reference 不存在: ${file}` };
    }
    if (!isInside(root, target)) {
      return { error: 'file 路径越界（符号链接指向 skill 目录之外）' };
    }
    try {
      const stat = fs.statSync(target);
      if (!stat.isFile()) return { error: `reference 不存在: ${file}` };
      const { text, truncated } = readCappedText(target, this.maxReferenceBytes);
      return {
        content: truncated
          ? text.replace(
              /\n\n\[内容已截断：.*\]$/,
              `\n\n[内容已截断：原文 ${stat.size} 字节，仅显示前 ${this.maxReferenceBytes} 字节]`,
            )
          : text,
      };
    } catch {
      return { error: `reference 不存在: ${file}` };
    }
  }
}

/** 读取多个目录内的 Skill；同名后者覆盖前者（用户目录覆盖内置）。 */
export function loadSkills(
  dirs: string | string[] = [],
  options: SkillLoadOptions = {},
): SkillRegistry {
  const list = typeof dirs === 'string' ? [dirs] : dirs;
  const resolved = {
    ...options,
    maxSkillBytes: options.maxSkillBytes ?? DEFAULT_MAX_SKILL_BYTES,
    maxReferenceBytes: options.maxReferenceBytes ?? DEFAULT_MAX_REFERENCE_BYTES,
  };
  const log = resolved.logger ?? noopLogger;
  const byName = new Map<string, Skill>();
  for (const dir of list) {
    for (const skill of loadSkillsFromDir(dir, resolved)) {
      if (byName.has(skill.name)) {
        log.debug({ name: skill.name, file: skill.file }, 'Skill 被同名覆盖');
      }
      byName.set(skill.name, skill);
    }
  }
  return new SkillRegistry(
    [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    { maxReferenceBytes: resolved.maxReferenceBytes },
  );
}
