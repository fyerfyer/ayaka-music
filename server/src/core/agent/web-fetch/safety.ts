import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export interface ResolvedAddress {
  address: string;
  family: number;
}

export interface SafeUrl {
  url: URL;
  hostname: string;
  addresses: ResolvedAddress[];
}

export interface SafeFetchUrlDeps {
  lookup?: (hostname: string) => Promise<ResolvedAddress[]>;
}

const blockedIpv4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedIpv4.addSubnet(network, prefix, 'ipv4');
}

function isPublicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  return !blockedIpv4.check(address, 'ipv4');
}

function expandIpv6Tokens(tokens: string[]): number[] | null {
  const groups: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token.includes('.')) {
      if (i !== tokens.length - 1 || isIP(token) !== 4) return null;
      const octets = token.split('.').map((part) => Number(part));
      if (octets.length !== 4 || octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return null;
      }
      groups.push(((octets[0]! << 8) | octets[1]!) & 0xffff);
      groups.push(((octets[2]! << 8) | octets[3]!) & 0xffff);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
    groups.push(Number.parseInt(token, 16));
  }
  return groups;
}

function parseIpv6Groups(address: string): number[] | null {
  if (isIP(address) !== 6 || address.includes('%')) return null;
  const lower = address.toLowerCase();
  const doubleColon = lower.indexOf('::');
  if (doubleColon >= 0 && lower.indexOf('::', doubleColon + 2) >= 0) return null;

  if (doubleColon >= 0) {
    const leftPart = lower.slice(0, doubleColon);
    const rightPart = lower.slice(doubleColon + 2);
    const left = expandIpv6Tokens(leftPart ? leftPart.split(':') : []);
    const right = expandIpv6Tokens(rightPart ? rightPart.split(':') : []);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const groups = expandIpv6Tokens(lower.split(':'));
  if (!groups || groups.length !== 8) return null;
  return groups;
}

function isPublicIpv6(address: string): boolean {
  const groups = parseIpv6Groups(address);
  if (!groups) return false;
  const g0 = groups[0]!;
  const g1 = groups[1]!;
  const g2 = groups[2]!;
  const g3 = groups[3]!;
  const g4 = groups[4]!;
  const g5 = groups[5]!;
  const g6 = groups[6]!;
  const g7 = groups[7]!;

  const isUnspecified = groups.every((group) => group === 0);
  if (isUnspecified) return false;

  const isLoopback = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1;
  if (isLoopback) return false;

  // IPv4-mapped ::ffff:0:0/96：按内嵌 IPv4 判定。
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    const embedded = `${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`;
    return isPublicIpv4(embedded);
  }

  // IPv4-compatible ::/96（已废弃）。
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return false;
  // NAT64 64:ff9b::/96。
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return false;
  // Discard-only 100::/64。
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return false;
  // Teredo 2001::/32。
  if (g0 === 0x2001 && g1 === 0) return false;
  // Benchmarking 2001:2::/48。
  if (g0 === 0x2001 && g1 === 0x0002 && g2 === 0) return false;
  // ORCHID 2001:10::/28 / ORCHIDv2 2001:20::/28。
  if (g0 === 0x2001 && ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020)) return false;
  // Documentation 2001:db8::/32。
  if (g0 === 0x2001 && g1 === 0x0db8) return false;
  // 6to4 2002::/16。
  if (g0 === 0x2002) return false;
  // Documentation 3fff::/20。
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false;
  // ULA fc00::/7。
  if ((g0 & 0xfe00) === 0xfc00) return false;
  // Link-local fe80::/10。
  if ((g0 & 0xffc0) === 0xfe80) return false;
  // Site-local fec0::/10（已废弃）。
  if ((g0 & 0xffc0) === 0xfec0) return false;
  // Multicast ff00::/8。
  if ((g0 & 0xff00) === 0xff00) return false;
  // 只允许全球单播 2000::/3。
  if ((g0 & 0xe000) !== 0x2000) return false;

  return true;
}

export function isPublicIpAddress(address: string): boolean {
  if (typeof address !== 'string' || address.length === 0) return false;
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version === 6) return isPublicIpv6(address);
  return false;
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export class UrlLookupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UrlLookupError';
  }
}

async function defaultLookup(hostname: string): Promise<ResolvedAddress[]> {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => {
    const familyValue = entry.family as number | string;
    const family = familyValue === 'IPv6' ? 6 : familyValue === 'IPv4' ? 4 : Number(familyValue);
    return { address: entry.address, family };
  });
}

function normalizedHostname(url: URL): string {
  const raw = url.hostname.toLowerCase();
  if (raw.startsWith('[') && raw.endsWith(']')) return raw.slice(1, -1);
  return raw;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.replace(/\.+$/, '');
  if (!host) return true;
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local');
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 静态 URL 安全校验：协议/凭证/localhost/.local/字面量 IP，不做 DNS 解析。
 * 用于发送到远端抓取服务（TinyFish）前拦截本机/内网/凭证/非法 URL。
 */
export function assertSafeFetchUrlShape(rawUrl: string): SafeUrl {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError(`无效的 URL: ${rawUrl}`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError(`不支持的 URL 协议: ${url.protocol}`);
  }
  const schemeEnd = rawUrl.indexOf('://');
  const rawAuthority =
    schemeEnd >= 0 ? rawUrl.slice(schemeEnd + 3).split(/[/?#]/, 1)[0] ?? '' : '';
  if (url.username !== '' || url.password !== '' || rawAuthority.includes('@')) {
    throw new UnsafeUrlError('拒绝访问带用户名或密码的 URL');
  }

  const hostname = normalizedHostname(url);
  if (!hostname) {
    throw new UnsafeUrlError('URL 缺少主机名');
  }
  if (isBlockedHostname(hostname)) {
    throw new UnsafeUrlError(`拒绝访问本机或本地域名: ${hostname}`);
  }

  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    if (!isPublicIpAddress(hostname)) {
      throw new UnsafeUrlError(`拒绝访问本机、内网或保留地址: ${hostname}`);
    }
    return {
      url,
      hostname,
      addresses: [{ address: hostname, family: literalVersion }],
    };
  }
  return { url, hostname, addresses: [] };
}

export async function assertSafeFetchUrl(rawUrl: string, deps: SafeFetchUrlDeps = {}): Promise<SafeUrl> {
  const shape = assertSafeFetchUrlShape(rawUrl);
  if (shape.addresses.length > 0) return shape;

  const lookup = deps.lookup ?? defaultLookup;
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(shape.hostname);
  } catch (err) {
    throw new UrlLookupError(`域名解析失败: ${shape.hostname} (${errorMessage(err)})`);
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new UrlLookupError(`域名解析结果为空: ${shape.hostname}`);
  }
  for (const entry of addresses) {
    if (!entry || typeof entry.address !== 'string' || !isPublicIpAddress(entry.address)) {
      throw new UnsafeUrlError(`拒绝访问解析到非公网地址的域名: ${shape.hostname} -> ${entry?.address ?? 'unknown'}`);
    }
  }
  return {
    url: shape.url,
    hostname: shape.hostname,
    addresses: addresses.map((entry) => ({
      address: entry.address,
      family: typeof entry.family === 'number' ? entry.family : (isIP(entry.address) || 0),
    })),
  };
}
