/**
 * load_skill 工具：按需读取 Markdown playbook 正文。
 * prompt 只列 skill 名称/描述，模型判断需要细节时再调用，节省常驻 token。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import type { SkillRegistry } from '../skills.js';

export interface LoadSkillDeps {
  skills: SkillRegistry;
}

export function createLoadSkillTool(deps: LoadSkillDeps) {
  return createTool({
    id: 'load_skill',
    cacheTtlMs: 5 * 60_000,
    description:
      '读取领域 playbook 正文（Markdown）。当任务涉及多步流程或领域规则时，按 system prompt 的 Skills 列表传 name；' +
      '根 Skill 会返回 children（子技能）、references（可继续读取的参考文件）与 scripts（附带脚本，仅展示，不自动执行）。' +
      '需要某一篇参考文档时传 file="references/xxx.md"。返回 content 或 error（含可用 skill 名）。不要凭记忆执行长流程。',
    inputSchema: z.object({
      name: z.string().min(1),
      file: z
        .string()
        .optional()
        .describe('可选：references/ 下的相对路径；不传则读取 SKILL.md 正文'),
    }),
    outputSchema: z.object({
      name: z.string().optional(),
      content: z.string().optional(),
      parent: z.string().optional(),
      children: z.array(z.object({ name: z.string(), description: z.string() })).optional(),
      references: z.array(z.object({ path: z.string(), title: z.string() })).optional(),
      scripts: z.array(z.object({ path: z.string(), title: z.string() })).optional(),
      error: z.string().optional(),
    }),
    execute: async (input) => {
      const skill = deps.skills.get(input.name);
      if (!skill) {
        return {
          error: `未知 skill: ${input.name}（可用：${deps.skills.list().map((s) => s.name).join(', ')}）`,
        };
      }
      if (input.file) {
        const reference = deps.skills.getReference(input.name, input.file);
        if ('error' in reference) return { name: skill.name, error: reference.error };
        return { name: skill.name, content: reference.content };
      }
      const children = deps.skills.childrenOf(skill.name).map((child) => ({
        name: child.name,
        description: child.description,
      }));
      return {
        name: skill.name,
        content: skill.content,
        ...(skill.parent ? { parent: skill.parent } : {}),
        ...(children.length > 0 ? { children } : {}),
        ...(skill.references.length > 0 ? { references: skill.references } : {}),
        ...(skill.scripts.length > 0 ? { scripts: skill.scripts } : {}),
      };
    },
    toModelOutput: ({ output }) => {
      const result = output as {
        content?: string;
        error?: string;
        children?: Array<{ name: string; description: string }>;
        references?: Array<{ path: string; title: string }>;
      scripts?: Array<{ path: string; title: string }>;
      };
      return {
        type: 'text',
        value: [
          result.content ?? result.error ?? '',
          result.children?.length
            ? `\n子技能（需要时再 load_skill）：${result.children
                .map((child) => `${child.name}（${child.description}）`)
                .join('；')}`
            : '',
          result.references?.length
            ? `\n参考文件（需要时传 file）：${result.references
                .map((reference) => `${reference.path}（${reference.title}）`)
                .join('；')}`
            : '',
          result.scripts?.length
            ? `\n附带脚本（内部实现，不自动执行）：${result.scripts
                .map((script) => script.path)
                .join('；')}`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) => {
      const result = output as { name?: string; content?: string; error?: string };
      return result.error
        ? `Skill ${result.name ?? '未知'} 失败：${result.error}`
        : `Skill ${result.name ?? '未知'} 正文 ${result.content?.length ?? 0} 字`;
    },
  });
}
