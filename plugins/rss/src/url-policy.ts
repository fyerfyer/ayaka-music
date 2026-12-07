/**
 * URL policy and bounded body reader for remote feeds.
 *
 * Feed URLs come from users and from stored subscriptions, so they are an SSRF
 * boundary: by default only http(s) URLs whose hosts resolve to public
 * addresses are allowed. `sources.rss.allow_private_hosts: true` opts out for
 * self-hosted feeds (LAN podcast servers, localhost during development).
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const MAX_FEED_BYTES = 10 * 1024 * 1024;
export const MAX_REDIRECTS = 5;

export interface FeedFetchPolicy {
  allowPrivateHosts?: boolean;
  maxBytes?: number;
}

export class FeedUrlError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'FeedUrlError';
  }
}

export class FeedSizeError extends FeedUrlError {
  constructor(maxBytes: number) {
    super(`RSS feed exceeds the ${maxBytes} byte limit`);
    this.name = 'FeedSizeError';
  }
}

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

export function normalizeHost(hostname: string): string {
  return stripBrackets(hostname.trim().toLowerCase()).replace(/\.+$/, '');
}

/** Validate scheme/credentials without doing DNS; throws `FeedUrlError`. */
export function validateFeedUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FeedUrlError(`Invalid feed URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FeedUrlError(`Feed URL must use http(s), got ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new FeedUrlError('Feed URL must not contain credentials');
  }
  if (!url.hostname) throw new FeedUrlError('Feed URL has no host');
  return url;
}

const PRIVATE_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.home.arpa',
  '.lan',
  '.test',
  '.invalid',
  '.onion',
];

/** Localhost / mDNS / reserved internal hostnames. */
export function isPrivateHostname(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host) return true;
  if (host === 'localhost') return true;
  return PRIVATE_HOST_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix));
}

function ipv4InRange(a: number, b: number, c: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // this-network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function expandIpv6(address: string): number[] | null {
  let value = address.toLowerCase().split('%')[0] ?? '';
  if (!value.includes(':')) return null;

  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const v4 = value
      .slice(lastColon + 1)
      .split('.')
      .map((part) => Number(part));
    if (v4.length !== 4 || v4.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return null;
    }
    const high = ((v4[0]! << 8) | v4[1]!).toString(16);
    const low = ((v4[2]! << 8) | v4[3]!).toString(16);
    value = `${value.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const [headRaw = '', tailRaw = ''] = value.split('::');
  const head = headRaw ? headRaw.split(':') : [];
  const tail = tailRaw ? tailRaw.split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const words = [...head, ...Array<string>(missing).fill('0'), ...tail].map((part) =>
    Number.parseInt(part || '0', 16),
  );
  if (words.length !== 8 || words.some((word) => !Number.isInteger(word) || word < 0 || word > 0xffff)) {
    return null;
  }
  return words;
}

function embeddedIpv4(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

/** True for loopback/private/link-local/reserved IPv4 and IPv6 literals. */
export function isPrivateIp(address: string): boolean {
  const normalized = stripBrackets(address.trim());
  const version = isIP(normalized);
  if (version === 4) {
    const parts = normalized.split('.').map((part) => Number(part));
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
    return ipv4InRange(parts[0]!, parts[1]!, parts[2]!);
  }
  if (version !== 6) return false;

  const words = expandIpv6(normalized);
  if (!words) return false;
  const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  if (words.every((word) => word === 0)) return true; // ::
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0 && w7 === 1) {
    return true; // ::1
  }
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
    const v4 = embeddedIpv4(w6, w7).split('.').map(Number);
    return ipv4InRange(v4[0]!, v4[1]!, v4[2]!);
  }
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (w0 === 0x2001 && w1 === 0x0db8) return true; // documentation
  if (w0 === 0x2001 && w1 === 0x0000) return true; // Teredo
  if (w0 === 0x2002) {
    const v4 = embeddedIpv4(w1, w2).split('.').map(Number);
    return ipv4InRange(v4[0]!, v4[1]!, v4[2]!);
  }
  if (w0 === 0x0064 && w1 === 0xff9b) {
    const v4 = embeddedIpv4(w6, w7).split('.').map(Number);
    return ipv4InRange(v4[0]!, v4[1]!, v4[2]!);
  }
  return false;
}

/**
 * Reject URLs that are not http(s) or that point at private infrastructure.
 * Public hostnames are resolved and every returned address is checked; a
 * hostname with mixed public/private answers is rejected.
 */
export async function assertAllowedFeedUrl(
  raw: string,
  policy: Pick<FeedFetchPolicy, 'allowPrivateHosts'> = {},
): Promise<URL> {
  const url = validateFeedUrl(raw);
  if (policy.allowPrivateHosts) return url;

  const host = normalizeHost(url.hostname);
  if (isPrivateHostname(host)) {
    throw new FeedUrlError(`Feed host ${host} is private or local`);
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) throw new FeedUrlError(`Feed host ${host} is a private address`);
    return url;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new FeedUrlError(`Cannot resolve feed host ${host}`, { cause: error });
  }
  if (addresses.length === 0) {
    throw new FeedUrlError(`Cannot resolve feed host ${host}`);
  }
  for (const entry of addresses) {
    if (isPrivateIp(entry.address)) {
      throw new FeedUrlError(`Feed host ${host} resolves to a private address`);
    }
  }
  return url;
}

/** Read a response body as UTF-8 while enforcing a hard byte limit. */
export async function readBodyLimited(
  response: Response,
  maxBytes = MAX_FEED_BYTES,
): Promise<string> {
  const declaredHeader = response.headers.get('content-length');
  const declared = declaredHeader === null ? Number.NaN : Number(declaredHeader);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new FeedSizeError(maxBytes);
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new FeedSizeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}
