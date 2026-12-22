import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { parsedConfigSchema } from './schema.js';

/**
 * 设置页目录：server/settings.yaml 是唯一展示/布局源。
 * - fields 的 key 就是 config/ayaka.yaml 的点路径；
 * - 类型、默认值和最终校验仍来自 zod（schema.ts），这里只做控件与 UX 约束；
 * - 未出现在目录中的配置项只允许改 YAML，不通过设置页/REST 暴露。
 */

export class SettingsCatalogError extends Error {}
export class ConfigValidationError extends Error {}

export type SettingKind = 'string' | 'int' | 'number' | 'bool' | 'enum' | 'path' | 'list';
export type SettingControl = 'text' | 'password' | 'number' | 'switch' | 'select' | 'segmented' | 'path' | 'tags';

export const SETTING_GROUP_ICONS = [
  'download',
  'folder',
  'sparkles',
  'robot',
  'search',
  'microphone',
  'wave-sine',
  'desktop',
  'plug',
  'server',
] as const;
export const SETTING_GROUP_PANELS = ['sources', 'system', 'lyrics', 'audio', 'desktop'] as const;

export const SETTING_TEST_SERVICES = [
  'ai',
  'websearch',
  'webfetch',
  'jev',
  'lrcapi',
  'lrclib',
] as const;

export type SettingTestService = (typeof SETTING_TEST_SERVICES)[number];

export interface SettingOption {
  value: string;
  label: string;
  description?: string;
}

export interface SettingPreset {
  label: string;
  value: string;
}

export interface SettingDef {
  /** 扁平 key = YAML 点路径，例如 downloads.dir */
  key: string;
  path: readonly string[];
  kind: SettingKind;
  secret: boolean;
  enums?: readonly string[];
  min?: number;
  max?: number;
  zeroOrRange?: { min: number; max: number };
  label: string;
  description?: string;
  control?: SettingControl;
  options?: readonly SettingOption[];
  placeholder?: string;
  unit?: string;
  test?: SettingTestService;
  presets?: readonly SettingPreset[];
}

export interface SettingSectionInfo {
  id?: string;
  title: string;
  description?: string;
  note?: string;
  fields: readonly string[];
}

export type SettingGroupIcon = (typeof SETTING_GROUP_ICONS)[number];
export type SettingGroupPanel = (typeof SETTING_GROUP_PANELS)[number];

export interface SettingGroupInfo {
  id: string;
  label: string;
  description: string;
  icon?: SettingGroupIcon;
  panel?: SettingGroupPanel;
  sections: readonly SettingSectionInfo[];
}

export interface ParsedSetting {
  /** true = 删除该 YAML 路径，回退默认值 */
  reset: boolean;
  value?: unknown;
}

const optionSchema = z
  .object({
    value: z.union([z.string(), z.number(), z.boolean()]).transform(String),
    label: z.string().min(1),
    description: z.string().optional(),
  })
  .strict();

const presetSchema = z
  .object({
    label: z.string().min(1),
    value: z.string(),
  })
  .strict();

const fieldSchema = z
  .object({
    label: z.string().min(1),
    description: z.string().optional(),
    control: z
      .enum(['text', 'password', 'number', 'switch', 'select', 'segmented', 'path', 'tags'])
      .optional(),
    options: z.array(optionSchema).min(1).optional(),
    placeholder: z.string().optional(),
    unit: z.string().optional(),
    secret: z.boolean().optional(),
    min: z.number().int().optional(),
    max: z.number().int().optional(),
    zero_or_range: z.object({ min: z.number().int(), max: z.number().int() }).strict().optional(),
    test: z.enum(SETTING_TEST_SERVICES).optional(),
    presets: z.array(presetSchema).min(1).optional(),
  })
  .strict();

const sectionSchema = z
  .object({
    id: z.string().min(1).optional(),
    title: z.string().min(1),
    description: z.string().optional(),
    note: z.string().optional(),
    fields: z.array(z.string().min(1)).min(1),
  })
  .strict();

const groupSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    description: z.string().min(1),
    icon: z.enum(SETTING_GROUP_ICONS).optional(),
    panel: z.enum(SETTING_GROUP_PANELS).optional(),
    sections: z.array(sectionSchema).default([]),
  })
  .strict();

const catalogSchema = z
  .object({
    version: z.literal(1),
    groups: z.array(groupSchema).min(1),
    fields: z.record(z.string().min(1), fieldSchema),
  })
  .strict();

type CatalogYaml = z.output<typeof catalogSchema>;

const catalogDir = path.dirname(fileURLToPath(import.meta.url));
const SETTINGS_CATALOG_CANDIDATES = [
  // dev/src 与 repo 内的 dist 都解析到 server/settings.yaml
  path.resolve(catalogDir, '../../settings.yaml'),
  // 只分发 dist 时，build 会把 settings.yaml 复制到 dist/settings.yaml
  path.resolve(catalogDir, '../settings.yaml'),
];
const SETTINGS_CATALOG_PATH =
  SETTINGS_CATALOG_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ?? SETTINGS_CATALOG_CANDIDATES[0]!;

/** schema 默认值（未做路径展开），仅用于推断字段类型与默认值。 */
const DEFAULT_PARSED = parsedConfigSchema.parse({});

export function formatSettingValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return value.map((entry) => String(entry)).join('\n');
  return String(value);
}

export function getValueAtPath(root: unknown, pathParts: readonly string[]): unknown {
  let current: unknown = root;
  for (const part of pathParts) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
    .join('; ');
}

function inferKind(key: string, field: z.output<typeof fieldSchema>, defaultValue: unknown): SettingKind {
  if (field.options) return 'enum';
  if (typeof defaultValue === 'boolean') return 'bool';
  if (Array.isArray(defaultValue)) return 'list';
  if (typeof defaultValue === 'number') {
    return Number.isInteger(defaultValue) ? 'int' : 'number';
  }
  if (typeof defaultValue === 'string') {
    return field.control === 'path' ? 'path' : 'string';
  }
  throw new SettingsCatalogError(`${key}: 无法从默认值推断类型（${String(defaultValue)}）`);
}

function loadCatalogFile(): CatalogYaml {
  let text: string;
  try {
    text = fs.readFileSync(SETTINGS_CATALOG_PATH, 'utf8');
  } catch (err) {
    throw new SettingsCatalogError(
      `无法读取设置目录 ${SETTINGS_CATALOG_PATH}：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    throw new SettingsCatalogError(
      `设置目录 YAML 解析失败（${SETTINGS_CATALOG_PATH}）：${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const parsed = catalogSchema.safeParse(raw);
  if (!parsed.success) {
    throw new SettingsCatalogError(`设置目录校验失败：${formatZodIssues(parsed.error)}`);
  }
  return parsed.data as CatalogYaml;
}

function buildCatalog(raw: CatalogYaml): {
  groups: readonly SettingGroupInfo[];
  fields: readonly SettingDef[];
} {
  const fields: SettingDef[] = [];
  const byKey = new Map<string, SettingDef>();

  for (const [key, field] of Object.entries(raw.fields)) {
    const pathParts = key.split('.');
    if (pathParts.some((part) => part.trim() === '')) {
      throw new SettingsCatalogError(`${key}: 字段 key 不能有空的路径段`);
    }
    const defaultValue = getValueAtPath(DEFAULT_PARSED, pathParts);
    if (defaultValue === undefined) {
      throw new SettingsCatalogError(`${key}: 在 zod 默认配置中找不到该路径`);
    }
    const kind = inferKind(key, field, defaultValue);
    const options = field.options;
    if (options) {
      const values = options.map((option) => option.value);
      if (new Set(values).size !== values.length) {
        throw new SettingsCatalogError(`${key}: options 的 value 重复`);
      }
      const current = formatSettingValue(defaultValue);
      if (current !== '' && !values.includes(current)) {
        throw new SettingsCatalogError(`${key}: 默认值 ${current} 不在 options 中`);
      }
    }
    if (field.secret && typeof defaultValue !== 'string') {
      throw new SettingsCatalogError(`${key}: secret 字段的默认值必须是字符串`);
    }
    if (field.zero_or_range && kind !== 'int') {
      throw new SettingsCatalogError(`${key}: zero_or_range 只能用于整数字段`);
    }
    if ((field.min !== undefined || field.max !== undefined) && kind !== 'int' && kind !== 'number') {
      throw new SettingsCatalogError(`${key}: min/max 只能用于数字字段`);
    }
    if (field.zero_or_range && (field.min !== undefined || field.max !== undefined)) {
      throw new SettingsCatalogError(`${key}: zero_or_range 与 min/max 不能同时使用`);
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      throw new SettingsCatalogError(`${key}: min 不能大于 max`);
    }
    if (field.zero_or_range) {
      const { min, max } = field.zero_or_range;
      if (min > max) throw new SettingsCatalogError(`${key}: zero_or_range.min 不能大于 max`);
      const numeric = Number(defaultValue);
      if (numeric !== 0 && (numeric < min || numeric > max)) {
        throw new SettingsCatalogError(`${key}: 默认值 ${numeric} 不在 zero_or_range 内`);
      }
    }
    if (field.min !== undefined || field.max !== undefined) {
      const numeric = Number(defaultValue);
      const min = field.min ?? Number.MIN_SAFE_INTEGER;
      const max = field.max ?? Number.MAX_SAFE_INTEGER;
      if (numeric < min || numeric > max) {
        throw new SettingsCatalogError(`${key}: 默认值 ${numeric} 不在 min/max 内`);
      }
    }
    const def: SettingDef = {
      key,
      path: pathParts,
      kind,
      secret: field.secret === true,
      label: field.label,
      ...(field.description ? { description: field.description } : {}),
      ...(field.control ? { control: field.control } : {}),
      ...(options ? { options } : {}),
      ...(options ? { enums: options.map((option) => option.value) } : {}),
      ...(field.placeholder !== undefined ? { placeholder: field.placeholder } : {}),
      ...(field.unit ? { unit: field.unit } : {}),
      ...(field.min !== undefined ? { min: field.min } : {}),
      ...(field.max !== undefined ? { max: field.max } : {}),
      ...(field.zero_or_range ? { zeroOrRange: field.zero_or_range } : {}),
      ...(field.test ? { test: field.test } : {}),
      ...(field.presets ? { presets: field.presets } : {}),
    };
    fields.push(def);
    byKey.set(key, def);
  }

  const groupIds = new Set<string>();
  const referenced = new Set<string>();
  for (const group of raw.groups) {
    if (groupIds.has(group.id)) throw new SettingsCatalogError(`group id 重复: ${group.id}`);
    groupIds.add(group.id);
    if (group.sections.length === 0 && !group.panel) {
      throw new SettingsCatalogError(`group ${group.id}: 没有 sections 时必须声明 panel`);
    }
    const sectionIds = new Set<string>();
    for (const section of group.sections) {
      if (section.id) {
        if (sectionIds.has(section.id)) {
          throw new SettingsCatalogError(`group ${group.id}: section id 重复: ${section.id}`);
        }
        sectionIds.add(section.id);
      }
      for (const key of section.fields) {
        if (!byKey.has(key)) {
          throw new SettingsCatalogError(`group ${group.id} / section ${section.title}: 未定义的字段 ${key}`);
        }
        if (referenced.has(key)) {
          throw new SettingsCatalogError(`字段 ${key} 在 sections 中重复出现`);
        }
        referenced.add(key);
      }
    }
  }

  for (const key of byKey.keys()) {
    if (!referenced.has(key)) {
      throw new SettingsCatalogError(`字段 ${key} 未放入任何 section；不需要展示的配置请不要写进目录`);
    }
  }

  return { groups: raw.groups, fields };
}

const built = buildCatalog(loadCatalogFile());

export const SETTING_GROUPS: readonly SettingGroupInfo[] = built.groups;
export const SETTING_DEFS: readonly SettingDef[] = built.fields;

const byKey = new Map(built.fields.map((def) => [def.key, def]));

export function getSettingDef(key: string): SettingDef | null {
  return byKey.get(key) ?? null;
}

export function getSettingDefaultValue(key: string): string {
  const def = getSettingDef(key);
  if (!def) return '';
  return formatSettingValue(getValueAtPath(DEFAULT_PARSED, def.path));
}

/** 把字符串设置值转成 YAML 原生类型；空串表示删除覆盖。 */
export function parseSettingValue(def: SettingDef, raw: string): ParsedSetting {
  if (raw === '') return { reset: true };
  switch (def.kind) {
    case 'string':
    case 'path':
      return { reset: false, value: raw };
    case 'list': {
      const values: string[] = [];
      const seen = new Set<string>();
      for (const line of raw.split(/\r?\n/)) {
        const value = line.trim();
        if (!value || seen.has(value)) continue;
        seen.add(value);
        values.push(value);
      }
      return { reset: false, value: values };
    }
    case 'bool':
      if (raw !== 'true' && raw !== 'false') {
        throw new ConfigValidationError(`${def.key} 必须是 true / false`);
      }
      return { reset: false, value: raw === 'true' };
    case 'enum':
      if (!def.enums?.includes(raw)) {
        throw new ConfigValidationError(`${def.key} 必须是 ${def.enums?.join(' / ') ?? ''}`);
      }
      return { reset: false, value: raw };
    case 'int':
    case 'number': {
      if (!/^\d+(?:\.\d+)?$/.test(raw)) {
        throw new ConfigValidationError(`${def.key} 必须是非负数字`);
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        throw new ConfigValidationError(`${def.key} 不是有效数字`);
      }
      if (def.kind === 'int' && !Number.isSafeInteger(value)) {
        throw new ConfigValidationError(`${def.key} 超出安全整数范围`);
      }
      if (def.zeroOrRange) {
        const { min, max } = def.zeroOrRange;
        if (value !== 0 && (value < min || value > max)) {
          throw new ConfigValidationError(`${def.key} 必须是 0 或 ${min}-${max}`);
        }
      } else {
        const min = def.min ?? Number.MIN_SAFE_INTEGER;
        const max = def.max ?? Number.MAX_SAFE_INTEGER;
        if (value < min || value > max) {
          throw new ConfigValidationError(`${def.key} 必须是 ${min}-${max}`);
        }
      }
      return { reset: false, value };
    }
    default:
      throw new ConfigValidationError(`未知设置类型: ${def.key}`);
  }
}
