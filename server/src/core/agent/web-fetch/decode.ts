export const HTML_CONTENT_TYPES = new Set(['text/html', 'application/xhtml+xml']);

const SUPPORTED_CONTENT_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/plain',
  'application/json',
  'text/markdown',
]);

export function isSupportedContentType(mediaType: string): boolean {
  return SUPPORTED_CONTENT_TYPES.has(mediaType) || mediaType.startsWith('text/');
}

export function parseMediaType(contentTypeHeader: string): string {
  return (contentTypeHeader.split(';')[0] ?? '').trim().toLowerCase();
}

export function resolveCharset(contentTypeHeader: string): string | null {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentTypeHeader);
  return match?.[1] ?? null;
}

export function sniffHtmlMetaCharset(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 4096)).toString(
    'latin1',
  );
  const direct = /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9._-]+)/i.exec(head);
  if (direct?.[1]) return direct[1];
  const httpEquiv =
    /<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([A-Za-z0-9._-]+)/i.exec(
      head,
    );
  return httpEquiv?.[1] ?? null;
}

export function decodeWithLabel(bytes: Uint8Array, label: string): string | null {
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return null;
  }
}

export function decodeBody(bytes: Uint8Array, contentTypeHeader: string, mediaType = ''): string {
  // BOM 优先级最高。
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const decoded = decodeWithLabel(bytes, 'utf-16le');
    if (decoded !== null) return decoded;
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const decoded = decodeWithLabel(bytes, 'utf-16be');
    if (decoded !== null) return decoded;
  }

  const headerCharset = resolveCharset(contentTypeHeader);
  if (headerCharset) {
    const decoded = decodeWithLabel(bytes, headerCharset);
    if (decoded !== null) return decoded;
  }
  if (!mediaType || HTML_CONTENT_TYPES.has(mediaType)) {
    const metaCharset = sniffHtmlMetaCharset(bytes);
    if (metaCharset) {
      const decoded = decodeWithLabel(bytes, metaCharset);
      if (decoded !== null) return decoded;
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}
