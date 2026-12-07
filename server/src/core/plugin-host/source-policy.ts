/**
 * 替代源策略：插件 manifest 声明 role/priority，core 只消费这份策略。
 *
 * 这样新增 YouTube/SoundCloud 等替代源时不需要改 core/search；没有声明的插件
 * 默认按普通音乐源、0 分处理。
 */
import type { AlternativeSourceMeta } from '@ayaka-music-pipe/plugin-sdk';

export interface SourcePolicyEntry extends AlternativeSourceMeta {
  displayName?: string;
}

export type SourcePolicy = Record<string, SourcePolicyEntry>;

export const DEFAULT_SOURCE_POLICY: SourcePolicyEntry = { role: 'music', priority: 0 };

export function sourcePolicyEntry(
  policy: SourcePolicy | undefined,
  platform: string,
): SourcePolicyEntry {
  return policy?.[platform] ?? DEFAULT_SOURCE_POLICY;
}

export function sourceRoleLabel(role: AlternativeSourceMeta['role']): string {
  switch (role) {
    case 'podcast':
      return '播客来源';
    case 'video':
      return '视频来源';
    case 'music':
      return '音乐来源';
    case 'generic':
      return '其他来源';
  }
}
