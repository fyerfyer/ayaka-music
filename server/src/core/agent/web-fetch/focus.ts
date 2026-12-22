import { sliceTextSafe } from '@ayaka-music-pipe/agent-kit';
import { DEFAULT_FETCH_MAX_CHARS } from './text-utils.js';

export interface FocusResult {
  content: string;
  totalChars: number;
  truncated: boolean;
  matched: boolean;
}

type Block =
  | { kind: 'heading'; level: number; line: string; lineIndex: number }
  | { kind: 'table'; lines: string[]; lineIndices: number[] }
  | { kind: 'paragraph'; lines: string[]; lineIndices: number[] };

interface HeadingRef {
  level: number;
  lineIndex: number;
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;

function tokenizeFocus(focus: string): string[] {
  const tokens = focus
    .toLowerCase()
    .split(/[\s\p{P}\p{S}]+/u)
    .map((token) => token.trim())
    .filter(Boolean);
  return [...new Set(tokens)];
}

function lineHasAnyToken(line: string, tokens: readonly string[]): boolean {
  const lower = line.toLowerCase();
  return tokens.some((token) => lower.includes(token));
}

function lineHasAllTokens(line: string, tokens: readonly string[]): boolean {
  const lower = line.toLowerCase();
  return tokens.every((token) => lower.includes(token));
}

function parseBlocks(lines: readonly string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({
        kind: 'heading',
        level: heading[1]!.length,
        line,
        lineIndex: i,
      });
      i += 1;
      continue;
    }
    if (line.includes('|')) {
      const startLines: string[] = [];
      const startIndices: number[] = [];
      while (i < lines.length) {
        const current = lines[i]!;
        if (!current.trim() || !current.includes('|')) break;
        startLines.push(current);
        startIndices.push(i);
        i += 1;
      }
      blocks.push({ kind: 'table', lines: startLines, lineIndices: startIndices });
      continue;
    }
    const paragraphLines: string[] = [];
    const paragraphIndices: number[] = [];
    while (i < lines.length) {
      const current = lines[i]!;
      if (!current.trim() || current.includes('|') || HEADING_RE.test(current)) break;
      paragraphLines.push(current);
      paragraphIndices.push(i);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', lines: paragraphLines, lineIndices: paragraphIndices });
  }
  return blocks;
}

function hasMarkdownTableSeparator(lines: readonly string[]): boolean {
  return lines.length >= 2 && TABLE_SEPARATOR_RE.test(lines[1]!);
}

/**
 * 对抓取正文做确定性聚焦：按空白/标点拆词（大小写不敏感，CJK 子串匹配），
 * 返回命中的 Markdown 标题、段落与表格行（保留文档顺序）；无命中回退截断原文。
 */
export function applyFocus(
  content: string,
  focus: string,
  maxChars: number = DEFAULT_FETCH_MAX_CHARS,
): FocusResult {
  const limit = Number.isFinite(maxChars)
    ? Math.max(0, Math.floor(maxChars))
    : DEFAULT_FETCH_MAX_CHARS;
  const normalized = content.replace(/\r\n?/g, '\n');
  const tokens = tokenizeFocus(focus);
  if (tokens.length === 0) {
    const fallback = sliceTextSafe(normalized, limit);
    return {
      content: fallback,
      totalChars: normalized.length,
      truncated: fallback.length < normalized.length,
      matched: false,
    };
  }

  const lines = normalized.split('\n');
  const blocks = parseBlocks(lines);
  const marked = new Set<number>();
  const headingStack: HeadingRef[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    if (block.kind === 'heading') {
      // 只有标题本身命中全部 focus token 时才展开其整个章节，避免常见词把全页带出。
      if (lineHasAllTokens(block.line, tokens)) {
        marked.add(block.lineIndex);
        for (let next = index + 1; next < blocks.length; next += 1) {
          const sibling = blocks[next]!;
          if (sibling.kind === 'heading' && sibling.level <= block.level) break;
          for (const lineIndex of sibling.kind === 'heading'
            ? [sibling.lineIndex]
            : sibling.lineIndices) {
            marked.add(lineIndex);
          }
        }
      }
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= block.level) {
        headingStack.pop();
      }
      headingStack.push({ level: block.level, lineIndex: block.lineIndex });
      continue;
    }

    const markAncestors = () => {
      for (const heading of headingStack) marked.add(heading.lineIndex);
    };

    if (block.kind === 'table') {
      if (hasMarkdownTableSeparator(block.lines)) {
        // Markdown 表格有明确表头 + 分隔线：表头命中才展开整表。
        const headerCount = 2;
        const headerLines = block.lines.slice(0, headerCount);
        const headerMatched = headerLines.some((line) => lineHasAnyToken(line, tokens));
        const matchedRows: number[] = [];
        for (let row = headerCount; row < block.lines.length; row += 1) {
          if (lineHasAnyToken(block.lines[row]!, tokens)) matchedRows.push(row);
        }
        if (headerMatched) {
          for (const lineIndex of block.lineIndices) marked.add(lineIndex);
          markAncestors();
        } else if (matchedRows.length > 0) {
          for (let row = 0; row < headerCount; row += 1) marked.add(block.lineIndices[row]!);
          for (const row of matchedRows) marked.add(block.lineIndices[row]!);
          markAncestors();
        }
      } else {
        // 本地提取的 pipe 行没有表头分隔线：逐行匹配，首行只作为上下文附带，避免命中首行时带出整表。
        const matchedRows: number[] = [];
        for (let row = 0; row < block.lines.length; row += 1) {
          if (lineHasAnyToken(block.lines[row]!, tokens)) matchedRows.push(row);
        }
        if (matchedRows.length > 0) {
          if (!matchedRows.includes(0)) marked.add(block.lineIndices[0]!);
          for (const row of matchedRows) marked.add(block.lineIndices[row]!);
          markAncestors();
        }
      }
      continue;
    }

    const blockLength = block.lines.reduce((sum, line) => sum + line.length + 1, 0);
    const longBlock = block.lines.length > 20 || blockLength > 2000;
    if (!longBlock) {
      if (block.lines.some((line) => lineHasAnyToken(line, tokens))) {
        for (const lineIndex of block.lineIndices) marked.add(lineIndex);
        markAncestors();
      }
    } else {
      const hitRows = new Set<number>();
      for (let row = 0; row < block.lines.length; row += 1) {
        if (lineHasAnyToken(block.lines[row]!, tokens)) {
          hitRows.add(Math.max(0, row - 1));
          hitRows.add(row);
          hitRows.add(Math.min(block.lines.length - 1, row + 1));
        }
      }
      if (hitRows.size > 0) {
        for (const row of [...hitRows].sort((a, b) => a - b)) {
          marked.add(block.lineIndices[row]!);
        }
        markAncestors();
      }
    }
  }

  if (marked.size === 0) {
    const fallback = sliceTextSafe(normalized, limit);
    return {
      content: fallback,
      totalChars: normalized.length,
      truncated: fallback.length < normalized.length,
      matched: false,
    };
  }

  const sorted = [...marked].sort((a, b) => a - b);
  const parts: string[] = [];
  let previous = -1;
  for (const lineIndex of sorted) {
    if (previous !== -1 && lineIndex > previous + 1) parts.push('');
    parts.push(lines[lineIndex] ?? '');
    previous = lineIndex;
  }
  const selected = parts.join('\n').trim();
  const contentSlice = sliceTextSafe(selected, limit);
  return {
    content: contentSlice,
    totalChars: selected.length,
    truncated: contentSlice.length < selected.length,
    matched: true,
  };
}
