import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';
import {
  cleanTitle,
  normalizeText,
  resolveMaxChars,
  truncateNormalized,
  type ExtractOptions,
  type ExtractedContent,
} from './text-utils.js';
import {
  removeNoise,
  unwrapLayoutTemplates,
  type DomDocument,
} from './extract-noise.js';
import {
  decorateTablesForReadability,
  extractFallbackBodyText,
  extractTableBlocks,
  missingTableRowsText,
} from './extract-tables.js';

export {
  DEFAULT_FETCH_MAX_CHARS,
  MAX_FETCH_MAX_CHARS,
  MAX_FETCH_SOURCE_CHARS,
  resolveMaxChars,
  type ExtractOptions,
  type ExtractedContent,
} from './text-utils.js';

function parseWithReadability(document: DomDocument): { title?: string; textContent: string } | null {
  try {
    const readability = new Readability(
      document as unknown as ConstructorParameters<typeof Readability>[0],
    );
    const parsed = readability.parse();
    if (!parsed) return null;
    return {
      title: cleanTitle(parsed.title ?? undefined),
      textContent: typeof parsed.textContent === 'string' ? parsed.textContent : '',
    };
  } catch {
    return null;
  }
}

function safeParseDocument(html: string): DomDocument | null {
  try {
    const parsed = parseHTML(html);
    const document = (parsed as unknown as { document?: DomDocument }).document;
    return document ?? null;
  } catch {
    return null;
  }
}

export function extractReadableContent(html: string, options?: ExtractOptions): ExtractedContent {
  const maxChars = resolveMaxChars(options?.maxChars);
  const input = typeof html === 'string' ? html : '';
  if (!input.trim()) return truncateNormalized('', maxChars);

  const document = safeParseDocument(input);
  if (!document) return truncateNormalized('', maxChars);

  // 有些站点把正文包在 <template> 里（如萌娘百科的 MOE_SKIN_TEMPLATE_BODYCONTENT）：
  // 在噪声清理前把最大的非隐藏结构化模板展开成真实 DOM，后续 CSS/表格/Readability 才能正常工作。
  unwrapLayoutTemplates(document);
  removeNoise(document);

  let fallbackTitle: string | undefined;
  try {
    fallbackTitle =
      cleanTitle(document.querySelector('title')?.textContent) ??
      cleanTitle(document.querySelector('h1')?.textContent);
  } catch {
    fallbackTitle = undefined;
  }

  const tableBlocks = extractTableBlocks(document);
  const fallbackBodyText = extractFallbackBodyText(document, tableBlocks);

  decorateTablesForReadability(document);
  const readability = parseWithReadability(document);

  const readabilityTitle = cleanTitle(readability?.title);
  const title = readabilityTitle ?? fallbackTitle;

  let primary = normalizeText(readability?.textContent ?? '');
  if (!primary) {
    primary = normalizeText(fallbackBodyText);
  }

  const supplement = missingTableRowsText(primary, tableBlocks);
  const normalized = normalizeText(supplement ? `${primary}\n\n${supplement}` : primary);

  const result = truncateNormalized(normalized, maxChars);
  return title ? { title, ...result } : result;
}

export function normalizePlainText(text: string, options?: ExtractOptions): ExtractedContent {
  const maxChars = resolveMaxChars(options?.maxChars);
  const normalized = normalizeText(typeof text === 'string' ? text : '');
  return truncateNormalized(normalized, maxChars);
}
