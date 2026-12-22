import { cleanInlineText } from './text-utils.js';
import { closestTag, isHiddenInTree, type DomDocument, type DomNode } from './extract-noise.js';

export interface TableRow {
  cells: string[];
  line: string;
}

export interface TableBlock {
  table: DomNode;
  caption?: string;
  rows: TableRow[];
  lines: string[];
  candidate: boolean;
}

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'ul',
]);

export function extractTableBlocks(document: DomDocument): TableBlock[] {
  const blocks: TableBlock[] = [];
  let tables: DomNode[] = [];
  try {
    tables = Array.from(document.querySelectorAll('table'));
  } catch {
    return blocks;
  }

  for (const table of tables) {
    if (isHiddenInTree(table)) continue;
    let caption: DomNode | null = null;
    try {
      caption = table.querySelector?.('caption') ?? null;
    } catch {
      caption = null;
    }
    const captionText = cleanInlineText(caption?.textContent) || undefined;

    let rowNodes: DomNode[] = [];
    try {
      rowNodes = Array.from(table.querySelectorAll?.('tr') ?? []);
    } catch {
      rowNodes = [];
    }
    const rows: TableRow[] = [];
    for (const rowNode of rowNodes) {
      const owningTable = closestTag(rowNode, 'table');
      if (owningTable && owningTable !== table) continue;
      let cellNodes: DomNode[] = [];
      try {
        cellNodes = Array.from(rowNode.querySelectorAll?.('th, td') ?? []);
      } catch {
        cellNodes = [];
      }
      const cells = cellNodes
        .filter((cell) => {
          const owningRow = closestTag(cell, 'tr');
          return !owningRow || owningRow === rowNode;
        })
        .map((cell) => cleanInlineText(cell.textContent))
        .filter(Boolean);
      if (cells.length === 0) continue;
      rows.push({ cells, line: cells.join(' | ') });
    }
    if (rows.length === 0) continue;

    // 通用导航表启发式：链接条目很多且链接文字占比很高时，多半是导航框/目录而非正文表格。
    let linkCount = 0;
    let linkTextLength = 0;
    let linkNodes: DomNode[] = [];
    try {
      linkNodes = Array.from(table.querySelectorAll?.('a') ?? []);
    } catch {
      linkNodes = [];
    }
    for (const link of linkNodes) {
      const text = cleanInlineText(link.textContent);
      if (!text) continue;
      linkCount += 1;
      linkTextLength += text.length;
    }
    const totalTextLength = rows.reduce(
      (sum, row) => sum + row.cells.reduce((cellSum, cell) => cellSum + cell.length, 0),
      0,
    );
    const linkRatio = totalTextLength > 0 ? linkTextLength / totalTextLength : 0;
    const inArticle = Boolean(closestTag(table, 'main, article, [role="main"]'));
    const hasCaption = Boolean(captionText);
    let hasNearbyHeading = false;
    let scope: DomNode | null | undefined = table;
    for (let level = 0; scope && level < 3 && !hasNearbyHeading; level += 1) {
      let sibling = scope.previousElementSibling ?? null;
      for (let depth = 0; sibling && depth < 3; depth += 1) {
        const tag = (sibling.tagName ?? '').toLowerCase();
        if (/^h[1-6]$/.test(tag) || sibling.querySelector?.('h1, h2, h3, h4, h5, h6')) {
          hasNearbyHeading = true;
          break;
        }
        sibling = sibling.previousElementSibling ?? null;
      }
      scope = scope.parentElement;
    }
    // 高链接密度的导航框通常没有 caption/邻近标题；有标题的作品/曲目表不能因链接多被误删。
    if (linkCount >= 4 && linkRatio >= 0.65 && !hasCaption && !hasNearbyHeading) continue;
    const lines = captionText ? [captionText, ...rows.map((row) => row.line)] : rows.map((row) => row.line);
    blocks.push({
      table,
      ...(captionText ? { caption: captionText } : {}),
      rows,
      lines,
      candidate: inArticle || hasCaption || hasNearbyHeading,
    });
  }
  return blocks;
}

function serializeDom(node: DomNode, tableLines: Map<DomNode, string[]>): string {
  if (node.nodeType === 3) return node.textContent ?? '';
  if (node.nodeType !== 1) return '';
  const tag = (node.tagName ?? '').toLowerCase();
  if (tag === 'br') return '\n';

  const mappedTableLines = tag === 'table' ? tableLines.get(node) : undefined;
  if (mappedTableLines) return `\n${mappedTableLines.join('\n')}\n`;

  let children: DomNode[] = [];
  try {
    children = node.childNodes ? Array.from(node.childNodes) : [];
  } catch {
    children = [];
  }
  const inner = children.map((child) => serializeDom(child, tableLines)).join('');

  if (tag === 'tr') return `\n${inner.trim()}\n`;
  if (tag === 'td' || tag === 'th') return `${inner.trim()} `;
  if (BLOCK_TAGS.has(tag)) return `\n${inner}\n`;
  return inner;
}

export function extractFallbackBodyText(document: DomDocument, blocks: TableBlock[]): string {
  let body: DomNode | null = null;
  try {
    body = document.querySelector('body') ?? document.documentElement ?? null;
  } catch {
    body = null;
  }
  if (!body) return '';
  const tableLines = new Map<DomNode, string[]>();
  for (const block of blocks) tableLines.set(block.table, block.lines);
  return serializeDom(body, tableLines);
}

export function decorateTablesForReadability(document: DomDocument): void {
  const createTextNode = document.createTextNode?.bind(document);
  if (!createTextNode) return;
  let tables: DomNode[] = [];
  try {
    tables = Array.from(document.querySelectorAll('table'));
  } catch {
    return;
  }

  for (const table of tables) {
    let caption: DomNode | null = null;
    try {
      caption = table.querySelector?.('caption') ?? null;
    } catch {
      caption = null;
    }
    if (caption?.appendChild) {
      try {
        caption.appendChild(createTextNode('\n'));
      } catch {
        // 忽略 DOM 装饰失败，后续仍由表格补充兜底。
      }
    }

    let rowNodes: DomNode[] = [];
    try {
      rowNodes = Array.from(table.querySelectorAll?.('tr') ?? []);
    } catch {
      rowNodes = [];
    }
    for (const row of rowNodes) {
      const owningTable = closestTag(row, 'table');
      if (owningTable && owningTable !== table) continue;
      let cellNodes: DomNode[] = [];
      try {
        cellNodes = Array.from(row.querySelectorAll?.('th, td') ?? []);
      } catch {
        cellNodes = [];
      }
      const cells = cellNodes.filter((cell) => {
        const owningRow = closestTag(cell, 'tr');
        return !owningRow || owningRow === row;
      });
      cells.forEach((cell, index) => {
        if (!cell.appendChild) return;
        try {
          cell.appendChild(createTextNode(index < cells.length - 1 ? ' | ' : ' '));
        } catch {
          // 忽略单个单元格的装饰失败。
        }
      });
      if (row.appendChild) {
        try {
          row.appendChild(createTextNode('\n'));
        } catch {
          // 忽略行级换行装饰失败。
        }
      }
    }
  }
}

export function missingTableRowsText(primary: string, blocks: TableBlock[]): string {
  const compact = primary.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const missing: string[] = [];
  for (const block of blocks) {
    if (!block.candidate) continue;
    if (block.caption && !compact.includes(block.caption)) missing.push(block.caption);
    for (const row of block.rows) {
      const present = row.cells.every((cell) => compact.includes(cell));
      if (!present) missing.push(row.line);
    }
  }
  return missing.join('\n');
}
