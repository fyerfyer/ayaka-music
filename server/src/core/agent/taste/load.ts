/**
 * 品味 Markdown 解析（纯函数 + 文件读取）。
 *
 * 只做轻约定：artists.md 的 `## 名字` 是喜欢/熟悉的艺人；
 * profile.md 的分节文本用于核心摘要、排除项、探索比例；scenes.md 只作为全文笔记。
 * 不用 YAML/frontmatter，避免又回到“结构化知识卡片”。
 */
import fs from 'node:fs';
import path from 'node:path';
import type {
  TasteExclusions,
  TasteLoadOptions,
  TasteManualDocs,
  TasteProfile,
} from './types.js';
import { buildAutoProfile, type AutoProfileLibrary } from './auto.js';

const DEFAULT_EXPLORATION = 0.25;
const DEFAULT_MAX_PER_ARTIST = 2;

function readIfExists(file: string): string {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
}

/** 按目录顺序读取三个文档；同名文件后者覆盖前者。 */
export function loadTasteDocs(dirs: string[]): { docs: TasteManualDocs; files: string[] } {
  const byName = new Map<string, { text: string; file: string }>();
  for (const dir of dirs) {
    for (const name of ['profile.md', 'artists.md', 'scenes.md', 'voices.md'] as const) {
      const file = path.join(dir, name);
      const text = readIfExists(file);
      if (text.trim()) byName.set(name, { text, file });
    }
  }
  const docs: TasteManualDocs = {
    profile: byName.get('profile.md')?.text ?? '',
    artists: byName.get('artists.md')?.text ?? '',
    scenes: byName.get('scenes.md')?.text ?? '',
    voices: byName.get('voices.md')?.text ?? '',
    files: [...byName.values()].map((entry) => entry.file),
  };
  return { docs, files: docs.files };
}

function sectionText(markdown: string, heading: RegExp): string {
  const lines = markdown.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (heading.test(lines[i]!.trim())) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return '';
  const out: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^#{1,2}\s+/.test(line.trim()) && !heading.test(line.trim())) break;
    out.push(line);
  }
  return out.join('\n').trim();
}

/** `## 名字` 下的 `- 别名：A、B` → 关联检索词；用于发现页的模糊/关联结果。 */
export function parseArtistAliases(markdown: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let current = '';
  for (const line of markdown.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = heading[1]!.replace(/[（(].*?[）)]\s*$/, '').trim();
      continue;
    }
    if (!current || !/^#{1,2}\s+/.test(line)) {
      const alias = line.match(/^\s*[-*+]?\s*别名\s*[：:]\s*(.+)$/);
      if (!alias) continue;
      const names = alias[1]!
        .split(/[、,，/／]/)
        .map((name) => name.replace(/[（(].*?[）)]/g, '').trim())
        .filter(Boolean);
      if (names.length > 0) out[current] = [...new Set(names)];
    }
  }
  return out;
}

/** `## 名字` → 名字；忽略 `#` 一级标题和空标题。 */
export function parseArtistHeadings(markdown: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^##\s+(.+?)\s*$/);
    if (!match) continue;
    const name = match[1]!.replace(/[（(].*?[）)]\s*$/, '').trim();
    if (!name || /^(喜欢的艺人|Producer|为什么|想拓展)/.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

function parseMaleExceptions(text: string): string[] {
  const match = text.match(/男声例外[：:]\s*([^\n。；]+)/);
  if (!match) return [];
  return match[1]!
    .split(/[、,，/／]/)
    .map((name) => name.replace(/[（(].*?[）)]/g, '').trim())
    .filter(Boolean);
}

function sectionLines(markdown: string, heading: RegExp): string[] {
  const lines = markdown.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (heading.test(lines[i]!.trim())) {
      start = i + 1;
      break;
    }
  }
  if (start < 0) return [];
  const out: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (/^#{1,2}\s+/.test(line)) break;
    out.push(line);
  }
  return out;
}

/**
 * voices.md 约定：
 * `## 女声` / `## 男声` / `## 组合` 下的 `- 名字` 或逗号分隔名字。
 * 只做轻量文本解析，不引入 frontmatter；写错最多漏掉一个名字，不影响推荐主流程。
 */
export function parseVoiceHints(markdown: string): {
  female: string[];
  male: string[];
  group: string[];
  exceptions: string[];
} {
  const parse = (heading: RegExp): string[] => {
    const names = sectionLines(markdown, heading)
      .flatMap((line) => line.replace(/^[-*+]\s*/, '').split(/[、,，/／]/))
      .map((name) => name.replace(/[（(].*?[）)]/g, '').trim())
      .filter((name) => name.length > 0 && !/^[:：]/.test(name));
    return [...new Set(names)];
  };
  return {
    female: parse(/^##\s*(?:女声|女性|female)/i),
    male: parse(/^##\s*(?:男声|男性|male)(?!\s*例外)/i),
    group: parse(/^##\s*(?:组合|組合|group|mixed)/i),
    exceptions: parse(/^##\s*(?:男声例外|男性例外|male\s*exceptions?)/i),
  };
}

function parseExclusions(profile: string): TasteExclusions {
  const section = sectionText(profile, /^##\s*不喜欢\s*\/?\s*排除/);
  const text = section || profile;
  const hard = /不要|排除|不听|默认不要/;
  return {
    synthetic:
      /合成音|ボカロ原曲|VOCALOID\s*原曲|初音ミク|重音テト/i.test(text) &&
      /不要|排除|默认/.test(text),
    instrumental:
      /伴奏|卡拉OK|カラオケ|纯音乐|器乐/i.test(text) && hard.test(text),
    clip:
      /切片|杂谈|访谈|实况|talk/i.test(text) && hard.test(text),
    live:
      /(?:不要|排除)live|(?:不要|排除)现场/i.test(text),
    // 「女声为主，但不排斥某某」不是硬排除；只有明确的「不要男声」才设 true。
    male: /(?:不要|排除|不听)\s*男声|男声(?:全部|一律)?(?:不要|排除)/.test(text),
    slowBallad: /慢抒情|ballad|抒情.*(?:不要|太多|占主导)/i.test(text),
  };
}

function parseExplorationRatio(profile: string, fallback: number): number {
  const section = sectionText(profile, /^##\s*发现倾向/);
  const text = section || profile;
  const match = text.match(/(\d{1,2})\s*%/);
  if (!match) return fallback;
  const value = Number(match[1]) / 100;
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}

function parseMaxPerArtist(profile: string, fallback: number): number {
  const match = profile.match(/最多\s*(\d+)\s*首/);
  if (!match) return fallback;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 1 && value <= 10 ? value : fallback;
}

/** 只取核心偏好/喜欢两节的前几行，避免把整份档案塞进 system prompt。 */
export function parseCoreSummary(profile: string, maxChars = 700): string {
  const core = sectionText(profile, /^##\s*核心偏好/);
  const likes = sectionText(profile, /^##\s*喜欢/);
  const text = [core, likes].filter(Boolean).join('\n').replace(/\s+/g, ' ').trim();
  return text.slice(0, maxChars);
}

export function parseTasteProfile(
  docs: TasteManualDocs,
  options: TasteLoadOptions,
  auto: TasteProfile['auto'],
): TasteProfile {
  const voices = parseVoiceHints(docs.voices);
  return {
    manual: docs,
    favoriteArtists: parseArtistHeadings(docs.artists),
    artistAliases: parseArtistAliases(docs.artists),
    voiceHints: voices,
    maleExceptions: [...new Set([...parseMaleExceptions(docs.profile), ...voices.exceptions])],
    exclusions: parseExclusions(docs.profile),
    explorationRatio: parseExplorationRatio(
      docs.profile,
      options.explorationRatio ?? DEFAULT_EXPLORATION,
    ),
    maxPerArtist: parseMaxPerArtist(docs.profile, options.maxPerArtist ?? DEFAULT_MAX_PER_ARTIST),
    coreSummary: parseCoreSummary(docs.profile),
    auto,
  };
}

export interface BuildTasteProfileOptions extends TasteLoadOptions {
  library?: AutoProfileLibrary | null;
  now?: () => number;
}

/** 读文档 + 聚合自动画像；调用方负责缓存（Agent 每轮/工具按需）。 */
export function buildTasteProfile(options: BuildTasteProfileOptions): TasteProfile {
  const { docs } = loadTasteDocs(options.dirs);
  const auto = buildAutoProfile(options.library ?? null, options.now?.() ?? Date.now());
  return parseTasteProfile(docs, options, auto);
}
