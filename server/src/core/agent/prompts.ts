/**
 * Agent system prompt 组装：文本在 assets/prompts/system.md，代码只负责把
 * 插件/工具/Skills/品味档案/偏好渲染进 {{placeholder}}。
 *
 * 这里不写任何具体工具 ID 的分支，也不维护 skill 路由表：
 * - 工具局部事实在 tool description；
 * - 跨工具流程/领域知识在 assets/skills/<name>/SKILL.md（frontmatter description 就是路由线索）；
 * - system prompt 只保留对任何工具集都成立的全局不变量。
 *
 * prompt 模板修改后需重启（与手工改 YAML 的语义一致）；文件缺失会在首次组装时抛错。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computePromptVersion as computeKitPromptVersion,
  formatPromptDate,
  renderPromptTemplate as renderKitPromptTemplate,
  validatePromptContext,
  type PromptSkillInfo,
  type PromptToolInfo,
} from '@ayaka-music-pipe/agent-kit';

export type { PromptSkillInfo, PromptToolInfo };
export { validatePromptContext };

export interface PromptPluginInfo {
  platform: string;
  displayName?: string;
  supportedSearchType?: string[];
}

export interface BuildPromptInput {
  now: Date;
  plugins: PromptPluginInfo[];
  /** 实际注册的 ToolSpec 派生索引；未注册的工具不会出现在 prompt 里。 */
  tools: PromptToolInfo[];
  skills?: PromptSkillInfo[];
  /** 手动品味档案 + 自动收听画像的紧凑文本（Markdown 行） */
  tasteProfile?: string[];
  preferences?: {
    vocaloidCoverOnly?: boolean;
  };
}

const PROMPT_TEMPLATE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../assets/prompts/system.md',
);

const PLACEHOLDERS = [
  'date',
  'plugins',
  'skills',
  'tools',
  'writeTools',
  'tasteProfile',
  'preferences',
] as const;

let cachedTemplate: string | null = null;

/** 读取内置 prompt 模板；同一进程内缓存，修改后需重启。 */
export function loadPromptTemplate(): string {
  if (cachedTemplate !== null) return cachedTemplate;
  cachedTemplate = fs.readFileSync(PROMPT_TEMPLATE_PATH, 'utf8');
  return cachedTemplate;
}

/** 只替换 {{key}}，未知占位符直接报错，避免模板 typo 静默渲染成空段。 */
export function renderPromptTemplate(
  template: string,
  values: Record<string, string>,
): string {
  try {
    return renderKitPromptTemplate(template, values, PLACEHOLDERS);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${message}（${PROMPT_TEMPLATE_PATH}）`);
  }
}

/** prompt 版本 = 模板文本 + 组装函数源码 + skill 元数据/正文 的 hash；动态上下文不参与。 */
export function computePromptVersion(skills: PromptSkillInfo[] = []): string {
  return computeKitPromptVersion({
    template: loadPromptTemplate(),
    // 连组装函数源码一起 hash：改渲染逻辑也会变，不需要手工 bump。
    assemblySource: buildSystemPrompt.toString(),
    skills,
  });
}

export function buildSystemPrompt(input: BuildPromptInput): string {
  const pluginLines = input.plugins.map((plugin) => {
    const name = plugin.displayName ?? plugin.platform;
    const types = plugin.supportedSearchType?.length
      ? `（支持：${plugin.supportedSearchType.join('/')}）`
      : '';
    return `- ${name} [${plugin.platform}]${types}`;
  });
  const skills = input.skills ?? [];
  const roots = skills.filter((skill) => !skill.parent);
  const orphans = skills.filter(
    (skill) => skill.parent && !skills.some((s) => s.name === skill.parent),
  );
  const skillLines = [
    ...roots.map((skill) => {
      const children = skills.filter((child) => child.parent === skill.name);
      return [
        `- ${skill.name}${skill.description ? `：${skill.description}` : ''}`,
        ...children.map(
          (child) => `  - ${child.name}${child.description ? `：${child.description}` : ''}`,
        ),
      ].join('\n');
    }),
    ...orphans.map((skill) => `- ${skill.name}：${skill.description}`),
  ];
  const toolLines = input.tools.map((tool) =>
    tool.summary ? `- ${tool.id}：${tool.summary}` : `- ${tool.id}`,
  );
  const writeToolLines = input.tools
    .filter((tool) => tool.mutates)
    .map(
      (tool) =>
        `- ${tool.id}：${tool.approval === 'never' ? '直接执行' : '执行前按审批策略确认'}`,
    );
  const tasteLines = input.tasteProfile ?? [];
  const vocaloidCoverOnly = input.preferences?.vocaloidCoverOnly !== false;

  return renderPromptTemplate(loadPromptTemplate(), {
    date: formatPromptDate(input.now),
    plugins: pluginLines.length > 0 ? pluginLines.join('\n') : '- （无）',
    skills: skillLines.length > 0 ? skillLines.join('\n') : '- （无）',
    tools: toolLines.length > 0 ? toolLines.join('\n') : '- （无）',
    writeTools: writeToolLines.length > 0 ? writeToolLines.join('\n') : '- （无）',
    tasteProfile: tasteLines.length > 0 ? tasteLines.join('\n') : '- 未配置品味档案。',
    preferences: vocaloidCoverOnly
      ? '- 术曲/ボカロ 只推荐人声翻唱（歌ってみた/翻唱），原曲仅用于识别；除非用户明确要原曲。'
      : '- 未设置特殊偏好。',
  });
}
