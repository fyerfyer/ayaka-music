/**
 * prompt 模板渲染：只替换 {{key}}；未知占位符直接报错，避免模板 typo 静默渲染成空段。
 * 业务文本放在模板文件，代码只负责生成动态段（工具/技能/插件/偏好）。
 */
import { createHash } from 'node:crypto';

export interface PromptToolInfo {
  id: string;
  summary: string;
  /** 是否写操作；用于生成写操作/审批段落。 */
  mutates?: boolean;
  /** 审批标记：never / always / conditional。 */
  approval?: 'never' | 'always' | 'conditional';
}

export interface PromptSkillInfo {
  name: string;
  description: string;
  parent?: string;
  /** 正文参与 prompt 版本 hash（不直接进 prompt 文本）。 */
  content?: string;
}

export interface PromptValidationWarning {
  code: 'duplicate-tool' | 'dangling-skill-parent' | 'duplicate-skill' | 'empty-tool-summary';
  message: string;
}

export function renderPromptTemplate(
  template: string,
  values: Record<string, string>,
  allowedPlaceholders: Iterable<string> = Object.keys(values),
): string {
  const allowed = new Set(allowedPlaceholders);
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    if (!allowed.has(key)) {
      throw new Error(`未知 prompt 占位符: {{${key}}}`);
    }
    return values[key] ?? '';
  });
}

export function formatPromptDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface PromptVersionInput {
  template: string;
  /** 组装函数源码；改渲染逻辑也会让版本变化。 */
  assemblySource: string;
  skills?: PromptSkillInfo[];
}

/**
 * prompt 版本 = 模板文本 + 组装函数源码 + skill 元数据/正文 的 hash；动态上下文不参与。
 * 技能正文会影响模型行为，必须进 hash，否则改 playbook 后 trace 仍显示旧版本。
 */
export function computePromptVersion(input: PromptVersionInput): string {
  const skillPart = [...(input.skills ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((skill) => `${skill.name}\n${skill.parent ?? ''}\n${skill.description}\n${skill.content ?? ''}`)
    .join('\n');
  const hash = createHash('sha256')
    .update(input.template)
    .update('\n')
    .update(input.assemblySource)
    .update('\n')
    .update(skillPart)
    .digest('hex')
    .slice(0, 12);
  return `p${hash}`;
}

/** 启动/首轮校验：只返回警告，不因模板或目录内容不完整中断服务。 */
export function validatePromptContext(input: {
  tools: PromptToolInfo[];
  skills?: PromptSkillInfo[];
}): PromptValidationWarning[] {
  const warnings: PromptValidationWarning[] = [];
  const seenTools = new Set<string>();
  for (const tool of input.tools) {
    if (seenTools.has(tool.id)) {
      warnings.push({ code: 'duplicate-tool', message: `工具索引重复: ${tool.id}` });
    }
    seenTools.add(tool.id);
    if (!tool.summary.trim()) {
      warnings.push({ code: 'empty-tool-summary', message: `工具 ${tool.id} 的 description 为空` });
    }
  }
  const names = new Set<string>();
  for (const skill of input.skills ?? []) {
    if (names.has(skill.name)) {
      warnings.push({ code: 'duplicate-skill', message: `Skill 重复: ${skill.name}` });
    }
    names.add(skill.name);
  }
  for (const skill of input.skills ?? []) {
    if (skill.parent && !names.has(skill.parent)) {
      warnings.push({
        code: 'dangling-skill-parent',
        message: `Skill ${skill.name} 的 parent 不存在: ${skill.parent}`,
      });
    }
  }
  return warnings;
}
