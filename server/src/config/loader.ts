import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { ConfigInterpolationError, interpolateDocument } from './interpolate.js';
import { resolveConfig, type AyakaConfig } from './resolve.js';
import { parsedConfigSchema, type ParsedConfig } from './schema.js';

/** 仓库根：server/src/config 与 server/dist/config 向上三层都是仓库根。 */
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);

export const DEFAULT_CONFIG_PATH = path.join(REPO_ROOT, 'config', 'ayaka.yaml');

export class ConfigFileError extends Error {}

export interface LoadedConfig {
  path: string;
  /** 运行时对象（camelCase，路径已展开） */
  config: AyakaConfig;
  /** 与 YAML 形状一致的 parsed 配置，供设置页按点路径通用读写 */
  parsed: ParsedConfig;
  defaultParsed: ParsedConfig;
  created: boolean;
  /** YAML 路径 → 引用的环境变量（含未解析出值的） */
  interpolation: Map<string, string[]>;
}

export interface LoadConfigOptions {
  /** 不传则读 AYAKA_CONFIG，再回退 <repo>/config/ayaka.yaml */
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  /** 默认 true：文件不存在时生成稀疏配置 */
  createIfMissing?: boolean;
}

export function resolveConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  explicit?: string,
): string {
  const raw = explicit?.trim() || env.AYAKA_CONFIG?.trim();
  if (!raw) return DEFAULT_CONFIG_PATH;
  return path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(REPO_ROOT, raw);
}

/** 首次生成：只写头部注释；默认值在 schema，用户通过设置页或手工编辑补充。 */
export function buildInitialSparseYaml(): string {
  return [
    '# ayaka-music-pipe 唯一运行时配置源（本机私有，勿提交）',
    '# 所有键可省略，省略时使用内置默认值；完整键与说明见 config/ayaka.example.yaml。',
    '# 手工修改后需重启服务；设置页保存即时生效。',
  ].join('\n') + '\n';
}

/** 解析并校验 YAML 文本；不写文件。 */
export function parseConfigText(
  text: string,
  configPath: string,
  env: NodeJS.ProcessEnv = process.env,
): Omit<LoadedConfig, 'created'> {
  const doc = parseDocument(text, { merge: true, prettyErrors: true, strict: true });
  if (doc.errors.length > 0) {
    throw new ConfigFileError(
      `配置文件解析失败（${configPath}）：${doc.errors.map((err) => err.message).join('; ')}`,
    );
  }

  const docForEval = doc.clone();
  const interpolation = interpolateDocument(docForEval, env);
  const raw = docForEval.toJS({ maxAliasCount: 100 }) ?? {};
  const parsed = parsedConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
      .join('; ');
    throw new ConfigFileError(`配置文件校验失败（${configPath}）：${issues}`);
  }

  const baseDir = path.dirname(configPath);
  const defaultParsed = parsedConfigSchema.parse({});
  const config = resolveConfig(parsed.data, { baseDir, repoRoot: REPO_ROOT });

  return {
    path: configPath,
    config,
    parsed: parsed.data,
    defaultParsed,
    interpolation: interpolation.varsByPath,
  };
}

export function loadConfigFile(options: LoadConfigOptions = {}): LoadedConfig {
  const env = options.env ?? process.env;
  const configPath = resolveConfigPath(env, options.configPath);
  let created = false;

  if (!fs.existsSync(configPath)) {
    if (options.createIfMissing === false) {
      throw new ConfigFileError(`配置文件不存在: ${configPath}`);
    }
    writeFileAtomicSync(configPath, buildInitialSparseYaml());
    created = true;
  }

  const text = fs.readFileSync(configPath, 'utf8');
  try {
    return { ...parseConfigText(text, configPath, env), created };
  } catch (err) {
    if (err instanceof ConfigInterpolationError) {
      throw new ConfigFileError(`配置插值失败（${configPath}）：${err.message}`);
    }
    throw err;
  }
}

/** 同目录临时文件 → fsync → rename → fsync 目录；权限固定 0600（文件可能含密钥）。 */
export function writeFileAtomicSync(
  filePath: string,
  content: string,
  mode = 0o600,
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'wx', mode);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, filePath);
    try {
      const dirFd = fs.openSync(dir, 'r');
      fs.fsyncSync(dirFd);
      fs.closeSync(dirFd);
    } catch {
      // 目录 fsync 在部分文件系统不可用；rename 本身已原子
    }
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}
