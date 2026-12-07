/**
 * 本地音频内嵌元数据：只读取文件自带的标签/注释，不访问平台 API，不解音频。
 *
 * 网易云客户端下载的歌曲/播客会在 ID3 Comment 里写 `163 key(Don't modify):<base64>`，
 * base64 解码后是 AES-128-ECB 加密的 JSON。它只是私有元数据标签，不是音频 DRM；
 * 我们只提取描述/原名/译名/别名，用于歌词身份识别。
 */
import { createDecipheriv } from 'node:crypto';

const NETEASE_163_PREFIX = "163 key(Don't modify):";
const NETEASE_163_AES_KEY = Buffer.from('#14ljk_!\\]&0U<\'(');
const MAX_DESCRIPTION = 1200;
const MAX_COMMENT = 800;

export interface LocalEmbeddedMetadata {
  /** netease-163 = 网易云私有注释；comment = 普通注释兜底 */
  source: 'netease-163' | 'comment';
  kind?: 'music' | 'dj';
  /** 文件内嵌描述/简介（可能含原曲、本家、动画名、sm号等线索） */
  description?: string;
  musicName?: string;
  artists?: string[];
  album?: string;
  aliases?: string[];
  transNames?: string[];
  programName?: string;
  radioName?: string;
  brand?: string;
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function unique(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** 163 key 的 artist 既可能是 [[name, id], ...]，也可能是 [{name, id}, ...]。 */
function artistNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      out.push(entry);
      continue;
    }
    if (Array.isArray(entry) && typeof entry[0] === 'string') {
      out.push(entry[0]);
      continue;
    }
    if (entry && typeof entry === 'object') {
      const name = (entry as { name?: unknown }).name;
      if (typeof name === 'string') out.push(name);
    }
  }
  return unique(out);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return unique(value.filter((entry): entry is string => typeof entry === 'string'));
}

function normalizeDescription(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_DESCRIPTION);
}

interface RawMusic {
  musicName?: unknown;
  artist?: unknown;
  album?: unknown;
  alias?: unknown;
  transNames?: unknown;
}

interface RawProgram {
  programName?: unknown;
  programDesc?: unknown;
  mainMusic?: RawMusic;
  radioName?: unknown;
  brand?: unknown;
}

function musicFields(music: RawMusic): Pick<
  LocalEmbeddedMetadata,
  'musicName' | 'artists' | 'album' | 'aliases' | 'transNames'
> {
  const artists = artistNames(music.artist);
  const aliases = stringList(music.alias);
  const transNames = stringList(music.transNames);
  const album = text(music.album);
  return {
    ...(text(music.musicName) ? { musicName: text(music.musicName) } : {}),
    ...(artists.length > 0 ? { artists } : {}),
    ...(album ? { album } : {}),
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(transNames.length > 0 ? { transNames } : {}),
  };
}

/**
 * 解码单条 163 key；不是该格式、解密失败或 JSON 不合法时返回 null。
 * 只返回歌词识别需要的字段，不保留 id/图片/版权等无关数据。
 */
export function decodeNetease163Key(comment: string): LocalEmbeddedMetadata | null {
  const value = comment.trimStart();
  if (!value.startsWith(NETEASE_163_PREFIX)) return null;
  try {
    const encrypted = Buffer.from(value.slice(NETEASE_163_PREFIX.length), 'base64');
    const decipher = createDecipheriv('aes-128-ecb', NETEASE_163_AES_KEY, null);
    decipher.setAutoPadding(true);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    const match = decrypted.match(/^(music|dj):/);
    if (!match) return null;
    const kind = match[1] as 'music' | 'dj';
    const payload = JSON.parse(decrypted.slice(match[0].length)) as RawProgram & RawMusic;
    if (kind === 'music') {
      return { source: 'netease-163', kind, ...musicFields(payload) };
    }
    const description = text(payload.programDesc);
    const mainMusic = payload.mainMusic ?? {};
    return {
      source: 'netease-163',
      kind,
      ...(description ? { description: normalizeDescription(description) } : {}),
      ...musicFields(mainMusic),
      ...(text(payload.programName) ? { programName: text(payload.programName) } : {}),
      ...(text(payload.radioName) ? { radioName: text(payload.radioName) } : {}),
      ...(text(payload.brand) ? { brand: text(payload.brand) } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * 从音频 comments 里提取内嵌身份线索：优先解析 163 key；没有时退化为普通 comment 文本。
 * 无法解密的 163 key 不当作描述（密文对 LLM 没有意义）。
 */
export function extractEmbeddedMetadata(comments: readonly string[]): LocalEmbeddedMetadata | undefined {
  const plain: string[] = [];
  for (const comment of comments) {
    const value = comment.trim();
    if (!value) continue;
    if (value.startsWith(NETEASE_163_PREFIX)) {
      const decoded = decodeNetease163Key(value);
      if (decoded) return decoded;
      continue;
    }
    plain.push(value);
  }
  if (plain.length === 0) return undefined;
  const description = normalizeDescription(plain.join('\n').slice(0, MAX_COMMENT));
  return description ? { source: 'comment', description } : undefined;
}
