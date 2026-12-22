import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  buildSystemPrompt,
  computePromptVersion,
  loadPromptTemplate,
  renderPromptTemplate,
} from './prompts.js';
import { toolsetHash, type ToolSpec } from './tools/spec.js';

function tool(id: string, summary: string): { id: string; summary: string } {
  return { id, summary };
}

function spec(description: string, inputSchema: z.ZodTypeAny = z.object({ q: z.string() })): ToolSpec {
  return {
    id: 'search_music',
    description,
    inputSchema,
    mutates: false,
    approval: 'never',
    execute: async () => ({}),
  };
}

test('buildSystemPrompt：注入日期、插件清单、工具索引与 Skills 索引', () => {
  const prompt = buildSystemPrompt({
    now: new Date(2026, 10, 8),
    plugins: [
      { platform: 'netease-music', displayName: '网易云音乐', supportedSearchType: ['music', 'artist'] },
      { platform: 'bilibili' },
    ],
    tools: [tool('search_music', '跨源检索可播放条目'), tool('load_skill', '读取领域 playbook 正文')],
    skills: [{ name: 'vip-alternative', description: 'VIP/不可播替代流程' }],
  });
  assert.match(prompt, /2026-11-08/);
  assert.match(prompt, /- 网易云音乐 \[netease-music\]（支持：music\/artist）/);
  assert.match(prompt, /- bilibili \[bilibili\]/);
  assert.match(prompt, /- search_music：跨源检索可播放条目/);
  assert.match(prompt, /- load_skill：读取领域 playbook 正文/);
  assert.match(prompt, /- vip-alternative：VIP\/不可播替代流程/);
});

test('buildSystemPrompt：未注册的工具不出现在索引，也不产生工具专属规则', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [tool('search_music', '跨源检索可播放条目')],
  });
  assert.match(prompt, /search_music/);
  assert.doesNotMatch(prompt, /music_kb/);
  assert.doesNotMatch(prompt, /discover_anime_season/);
  assert.doesNotMatch(prompt, /find_playable_alternative/);
  assert.doesNotMatch(prompt, /create_playlist/);
  assert.doesNotMatch(prompt, /load_skill/);
});

test('buildSystemPrompt：Skills 索引是数据驱动的，没有手写路由映射', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [tool('load_skill', '读取领域 playbook 正文')],
    skills: [
      { name: 'vip-alternative', description: 'VIP/不可播替代流程' },
      { name: 'anime', description: '季番 OP/ED' },
    ],
  });
  assert.match(prompt, /- vip-alternative：VIP\/不可播替代流程/);
  assert.match(prompt, /- anime：季番 OP\/ED/);
  assert.doesNotMatch(prompt, /→ vip-alternative/);
  assert.doesNotMatch(prompt, /VIP\/不可播替代 →/);
});

test('buildSystemPrompt：注入品味档案与术曲偏好', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [tool('search_music', '跨源检索')],
    tasteProfile: ['- 核心口味：女声术曲翻唱、高能电子', '- 喜欢/熟悉：Alpha、Beta'],
    preferences: { vocaloidCoverOnly: true },
  });
  assert.match(prompt, /# 品味档案与最近收听/);
  assert.match(prompt, /Alpha、Beta/);
  assert.match(prompt, /术曲\/ボカロ 只推荐人声翻唱/);
});

test('buildSystemPrompt：关闭术曲偏好时不注入强制翻唱文案', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [tool('search_music', '跨源检索')],
    preferences: { vocaloidCoverOnly: false },
  });
  assert.match(prompt, /未设置特殊偏好/);
  assert.doesNotMatch(prompt, /术曲\/ボカロ 只推荐人声翻唱/);
});

test('buildSystemPrompt：全局不变量始终存在，不依赖具体工具是否注册', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [tool('search_music', '跨源检索')],
  });
  assert.match(prompt, /`?platform\/id`? 必须原样来自真实工具结果/);
  assert.match(prompt, /优先推荐可播放条目/);
  assert.match(prompt, /写操作会真实落库\/入队\/下载/);
  assert.match(prompt, /收尾必须有文本说明/);
  assert.match(prompt, /分页/);
  assert.match(prompt, /停止条件/);
  assert.match(prompt, /`page`\/`nextPage`\/`offset`/);
  assert.match(prompt, /未验证\/音源缺失/);
  assert.match(prompt, /不要.*反复/);
  assert.match(prompt, /默认按完整目录处理/);
  assert.match(prompt, /推荐几首/);
  assert.match(prompt, /可播放的完整版/);
  assert.match(prompt, /不设硬次数上限/);
  assert.match(prompt, /web_search_batch/);
  assert.match(
    prompt,
    /Call web_search before answering unless you're certain the answer can't have changed since your training cutoff\./,
  );
  assert.match(prompt, /`objective`/);
  assert.match(prompt, /search_music_batch/);
  assert.match(prompt, /web_fetch/);
  assert.match(prompt, /page.*不会展开网页正文|不会展开网页正文/);
  assert.doesNotMatch(prompt, /只有明确要求|只有明确说.*才走完整目录|推荐 ≠ 找全/);
  assert.doesNotMatch(prompt, /单轮工具调用控制在 6 次以内/);
  assert.doesNotMatch(prompt, /不要调用工具，也不要在正文里输出/);
});

test('renderPromptTemplate：替换占位符，未知占位符报错', () => {
  assert.equal(renderPromptTemplate('a {{date}} b', { date: '2026-11-19' }), 'a 2026-11-19 b');
  assert.throws(() => renderPromptTemplate('{{nope}}', {}), /未知 prompt 占位符/);
});

test('loadPromptTemplate：模板包含固定占位符', () => {
  const template = loadPromptTemplate();
  for (const key of ['date', 'plugins', 'skills', 'tools', 'tasteProfile', 'preferences']) {
    assert.match(template, new RegExp(`\\{\\{${key}\\}\\}`));
  }
});

test('computePromptVersion：随 skill metadata/正文变化', () => {
  const a = computePromptVersion([{ name: 'vip-alternative', description: '旧描述', content: '流程 A' }]);
  const b = computePromptVersion([{ name: 'vip-alternative', description: '新描述', content: '流程 A' }]);
  const c = computePromptVersion([{ name: 'vip-alternative', description: '旧描述', content: '流程 B' }]);
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^p[0-9a-f]{12}$/);
});

test('buildSystemPrompt：写操作段落只列 mutating 工具', () => {
  const prompt = buildSystemPrompt({
    now: new Date(),
    plugins: [],
    tools: [
      { id: 'search_music', summary: '检索' },
      { id: 'create_playlist', summary: '建歌单', mutates: true, approval: 'always' },
    ],
  });
  const section = prompt.split('# 写操作与审批')[1]!.split('# 品味档案')[0]!;
  assert.match(section, /create_playlist/);
  assert.doesNotMatch(section, /search_music/);
});

test('toolsetHash：对顺序稳定，description/schema 变化会变', () => {
  const a = spec('描述 A');
  const b = spec('描述 B');
  assert.equal(toolsetHash([a, b]), toolsetHash([b, a]));
  assert.notEqual(toolsetHash([a]), toolsetHash([b]));
  assert.notEqual(
    toolsetHash([a]),
    toolsetHash([spec('描述 A', z.object({ q: z.number() }))]),
  );
  assert.match(toolsetHash([a]), /^t[0-9a-f]{12}$/);
});
