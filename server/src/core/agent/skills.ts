/**
 * Skills 加载由 `@ayaka-music-pipe/agent-kit` 提供；这里注入应用日志与默认上限。
 */
import {
  loadSkills as loadKitSkills,
  type SkillLoadOptions,
} from '@ayaka-music-pipe/agent-kit';
import { getLogger } from '../logging.js';

const log = getLogger('agent-skills');

const logger = {
  warn: (obj: Record<string, unknown>, message: string): void => log.warn(obj, message),
  debug: (obj: Record<string, unknown>, message: string): void => log.debug(obj, message),
};

export {
  DEFAULT_MAX_REFERENCE_BYTES,
  DEFAULT_MAX_SKILL_BYTES,
  SkillRegistry,
  parseSkillMarkdown,
  type Skill,
  type SkillLoadOptions,
  type SkillReference,
  type SkillScript,
} from '@ayaka-music-pipe/agent-kit';

/** 读取多个目录内的 Skill；同名后者覆盖前者（用户目录覆盖内置）。 */
export function loadSkills(
  dirs: string | string[] = [],
  options: Omit<SkillLoadOptions, 'logger'> = {},
) {
  return loadKitSkills(dirs, { ...options, logger });
}
