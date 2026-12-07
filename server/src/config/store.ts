import fs from 'node:fs';
import path from 'node:path';
import { isMap, parseDocument } from 'yaml';
import {
  ConfigFileError,
  DEFAULT_CONFIG_PATH,
  REPO_ROOT,
  loadConfigFile,
  parseConfigText,
  writeFileAtomicSync,
  type LoadConfigOptions,
  type LoadedConfig,
} from './loader.js';
import { ConfigInterpolationError, interpolateDocument } from './interpolate.js';
import { isRecord } from './paths.js';
import { resolveConfig, type AyakaConfig } from './resolve.js';
import { parsedConfigSchema } from './schema.js';
import {
  ConfigValidationError,
  formatSettingValue,
  getSettingDef,
  getValueAtPath,
  parseSettingValue,
  type ParsedSetting,
  type SettingDef,
} from './catalog.js';

/** 未加载文件时的默认视图；仅供模块 import 初期与单测使用。 */
function defaultLoadedConfig(): LoadedConfig {
  const configPath = DEFAULT_CONFIG_PATH;
  const parsed = parsedConfigSchema.parse({});
  const config = resolveConfig(parsed, {
    baseDir: path.dirname(configPath),
    repoRoot: REPO_ROOT,
  });
  return {
    path: configPath,
    config,
    parsed,
    defaultParsed: parsed,
    created: false,
    interpolation: new Map(),
  };
}

export interface SecretMeta {
  configured: boolean;
  /** 该密钥引用的环境变量（未回显实际值） */
  env: string[];
}

function validationMessage(issues: Array<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
    .join('; ');
}

/**
 * 运行时配置唯一入口：内存中的 effective config + YAML 写回。
 * - getFlat 给现有服务提供扁平设置 key（与设置页协议一致）
 * - applySettings 重读磁盘文件、只改目标路径、注释保留、原子写入
 */
export class ConfigStore {
  private loaded: LoadedConfig;

  constructor(initial: LoadedConfig = defaultLoadedConfig()) {
    this.loaded = initial;
  }

  load(options: LoadConfigOptions = {}): LoadedConfig {
    this.loaded = loadConfigFile(options);
    return this.loaded;
  }

  get(): AyakaConfig {
    return this.loaded.config;
  }

  getPath(): string {
    return this.loaded.path;
  }

  /** 扁平设置 key（= YAML 点路径）→ effective 字符串值；未知 key 返回 null。 */
  getFlat(key: string): string | null {
    const def = getSettingDef(key);
    if (!def) return null;
    return formatSettingValue(getValueAtPath(this.loaded.parsed, def.path));
  }

  /** 该设置的内置默认值（用于设置页「默认」与 reset 归一化）。 */
  getDefaultFlat(key: string): string {
    const def = getSettingDef(key);
    if (!def) return '';
    return formatSettingValue(getValueAtPath(this.loaded.defaultParsed, def.path));
  }

  getSecretMeta(key: string): SecretMeta {
    const def = getSettingDef(key);
    if (!def) return { configured: false, env: [] };
    const yamlPath = def.path.join('.');
    const env = this.loaded.interpolation.get(yamlPath) ?? [];
    return {
      configured: (this.getFlat(key) ?? '').trim() !== '',
      env,
    };
  }

  /** 插件注册前读取 sources.<platform>；非对象视为配置错误。 */
  getSourceConfig(platform: string): Record<string, unknown> | null {
    const value = this.loaded.config.sources[platform];
    if (value === undefined) return null;
    if (!isRecord(value)) {
      throw new ConfigValidationError(`sources.${platform} 必须是对象`);
    }
    // 插件只拿到快照，避免第三方插件改配置对象影响后续读取
    return structuredClone(value);
  }

  /**
   * 应用设置页提交的扁平 key。空串 = 删除覆盖；值等于默认值时也删除（保持稀疏）。
   * 先校验全部 key，再重读磁盘、修改 Document、校验合并结果、原子写入。
   */
  applySettings(
    settings: Record<string, string>,
    env: NodeJS.ProcessEnv = process.env,
  ): { updated: string[] } {
    const edits: Array<{ def: SettingDef; parsed: ParsedSetting }> = [];
    for (const [key, raw] of Object.entries(settings)) {
      const def = getSettingDef(key);
      if (!def) throw new ConfigValidationError(`未知设置项: ${key}`);
      edits.push({ def, parsed: parseSettingValue(def, raw) });
    }
    if (edits.length === 0) return { updated: [] };

    let text: string;
    try {
      text = fs.readFileSync(this.loaded.path, 'utf8');
    } catch (err) {
      throw new ConfigFileError(
        `无法读取配置文件 ${this.loaded.path}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const doc = parseDocument(text, { merge: true, prettyErrors: true, strict: true });
    if (doc.errors.length > 0) {
      throw new ConfigFileError(
        `配置文件解析失败（${this.loaded.path}）：${doc.errors.map((err) => err.message).join('; ')}`,
      );
    }
    if (doc.contents === null) {
      doc.contents = doc.createNode({}) as unknown as NonNullable<typeof doc.contents>;
    } else if (!isMap(doc.contents)) {
      throw new ConfigFileError(`配置文件根节点必须是映射（${this.loaded.path}）`);
    }

    const pruneEmptyParents = (yamlPath: readonly string[]): void => {
      for (let depth = yamlPath.length - 1; depth > 0; depth -= 1) {
        const parentPath = yamlPath.slice(0, depth);
        const node = doc.getIn(parentPath.slice(), true) as unknown;
        if (isMap(node) && node.items.length === 0) doc.deleteIn(parentPath.slice());
        else break;
      }
    };

    try {
      for (const { def, parsed } of edits) {
        const yamlPath = [...def.path];
        const defaultValue = formatSettingValue(getValueAtPath(this.loaded.defaultParsed, def.path));
        if (parsed.reset || formatSettingValue(parsed.value) === defaultValue) {
          if (doc.hasIn(yamlPath)) {
            doc.deleteIn(yamlPath);
            pruneEmptyParents(yamlPath);
          }
          continue;
        }
        // 设置页写入的是字面量：把 $ 转义成 $$，避免值里的 ${...} 被当成插值
        const value =
          typeof parsed.value === 'string' ? parsed.value.split('$').join('$$') : parsed.value;
        doc.setIn(yamlPath, value);
      }
    } catch (err) {
      throw new ConfigFileError(
        `配置文件结构不合法，无法写入 ${this.loaded.path}：${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // 用未插值的 Document 写回：未改动的 ${ENV} 保持占位，避免把密钥内联。
    const docForEval = doc.clone();
    try {
      interpolateDocument(docForEval, env);
    } catch (err) {
      if (err instanceof ConfigInterpolationError) {
        throw new ConfigValidationError(`配置插值失败：${err.message}`);
      }
      throw err;
    }
    const raw = docForEval.toJS({ maxAliasCount: 100 }) ?? {};
    const parsed = parsedConfigSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ConfigValidationError(`配置校验失败：${validationMessage(parsed.error.issues)}`);
    }

    const newText = doc.toString({ lineWidth: 0 });
    writeFileAtomicSync(this.loaded.path, newText);
    const reloaded = parseConfigText(newText, this.loaded.path, env);
    this.loaded = { ...reloaded, created: this.loaded.created };
    return { updated: edits.map(({ def }) => def.key) };
  }

  /** 单测/迁移用：用一段文本替换内存状态（不写文件）。 */
  replaceFromText(text: string, env: NodeJS.ProcessEnv = process.env): LoadedConfig {
    const parsed = parseConfigText(text, this.loaded.path, env);
    this.loaded = { ...parsed, created: this.loaded.created };
    return this.loaded;
  }
}

export const configStore = new ConfigStore();

export function getConfig(): AyakaConfig {
  return configStore.get();
}
