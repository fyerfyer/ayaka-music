import { cleanInlineText } from './text-utils.js';

export interface DomNode {
  nodeType: number;
  textContent: string | null;
  tagName?: string;
  innerHTML?: string;
  childNodes?: ArrayLike<DomNode>;
  parentElement?: DomNode | null;
  previousElementSibling?: DomNode | null;
  content?: DomNode;
  remove?: () => void;
  appendChild?: (node: DomNode) => void;
  replaceWith?: (...nodes: DomNode[]) => void;
  querySelectorAll?: (selector: string) => ArrayLike<DomNode>;
  querySelector?: (selector: string) => DomNode | null;
  closest?: (selector: string) => DomNode | null;
  getAttribute?: (name: string) => string | null;
  hasAttribute?: (name: string) => boolean;
}

export interface DomDocument {
  documentElement?: DomNode | null;
  body?: DomNode | null;
  createElement?: (tag: string) => DomNode;
  createTextNode?: (text: string) => DomNode;
  querySelectorAll: (selector: string) => ArrayLike<DomNode>;
  querySelector: (selector: string) => DomNode | null;
}

export const NOISE_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'iframe',
  'nav',
  'footer',
  'aside',
  'form',
  '[hidden]',
  '[aria-hidden="true"]',
  '[role="navigation"]',
  '[role="complementary"]',
  '[class*="navbox"]',
  '[id*="navbox"]',
].join(', ');

export function closestTag(node: DomNode, selector: string): DomNode | null {
  try {
    return node.closest?.(selector) ?? null;
  } catch {
    return null;
  }
}

function nodeIsHidden(node: DomNode): boolean {
  try {
    if (node.hasAttribute?.('hidden')) return true;
    if ((node.getAttribute?.('aria-hidden') ?? '').toLowerCase() === 'true') return true;
    const style = (node.getAttribute?.('style') ?? '').toLowerCase();
    return /display\s*:\s*none|visibility\s*:\s*hidden/.test(style);
  } catch {
    return false;
  }
}

export function isHiddenInTree(node: DomNode): boolean {
  let current: DomNode | null | undefined = node;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (nodeIsHidden(current)) return true;
    current = current.parentElement;
  }
  return false;
}

export function unwrapLayoutTemplates(document: DomDocument): void {
  let templates: DomNode[] = [];
  try {
    templates = Array.from(document.querySelectorAll('template'));
  } catch {
    return;
  }
  if (templates.length === 0) return;

  let best: DomNode | null = null;
  let bestLength = 0;
  for (const template of templates) {
    if (isHiddenInTree(template)) continue;
    const textLength = cleanInlineText(template.textContent).length;
    if (textLength < 200) continue;
    const inner = template.content?.innerHTML ?? template.innerHTML ?? '';
    if (!/<(?:table|h[1-6]|p|div)\b/i.test(inner)) continue;
    if (textLength > bestLength) {
      best = template;
      bestLength = textLength;
    }
  }

  for (const template of templates) {
    if (template === best) continue;
    try {
      template.remove?.();
    } catch {
      // 移除模板噪声失败不影响主体提取。
    }
  }

  if (!best) return;
  try {
    const wrapper = document.createElement?.('div');
    if (!wrapper) {
      best.remove?.();
      return;
    }
    wrapper.innerHTML = best.content?.innerHTML ?? best.innerHTML ?? '';
    best.replaceWith?.(wrapper);
  } catch {
    try {
      best.remove?.();
    } catch {
      // 忽略模板展开失败。
    }
  }
}

export function removeNoise(document: DomDocument): void {
  try {
    for (const node of Array.from(document.querySelectorAll(NOISE_SELECTOR))) {
      try {
        node.remove?.();
      } catch {
        // 单个噪声节点移除失败不影响整体提取。
      }
    }
  } catch {
    // querySelectorAll 失败时继续使用原始文档。
  }
  try {
    for (const node of Array.from(document.querySelectorAll('[style]'))) {
      if (nodeIsHidden(node)) {
        try {
          node.remove?.();
        } catch {
          // 忽略内联隐藏节点移除失败。
        }
      }
    }
  } catch {
    // 忽略内联样式清理失败。
  }
  // 如果页面存在明确正文容器（main/article/role=main），容器外的表格（导航框/版权表等）不参与正文。
  try {
    const hasArticleRoot = document.querySelector('main, article, [role="main"]') !== null;
    if (hasArticleRoot) {
      for (const table of Array.from(document.querySelectorAll('table'))) {
        if (!closestTag(table, 'main, article, [role="main"]')) {
          try {
            table.remove?.();
          } catch {
            // 忽略容器外表格移除失败。
          }
        }
      }
    }
  } catch {
    // 忽略容器过滤失败。
  }
}
