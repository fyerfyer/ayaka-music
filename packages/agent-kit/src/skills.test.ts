import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSkills, parseSkillMarkdown } from './skills.js';

test('parseSkillMarkdown：解析 frontmatter 与正文，缺省用文件名兜底', () => {
  const skill = parseSkillMarkdown(
    '---\nname: test-skill\ndescription: 一个测试技能\n---\n\n# 正文\n内容',
    'fallback.md',
  );
  assert.equal(skill.name, 'test-skill');
  assert.equal(skill.description, '一个测试技能');
  assert.equal(skill.content, '# 正文\n内容');
  assert.equal(parseSkillMarkdown('# 只有正文', 'no-front.md').name, 'no-front');
});

test('loadSkills：目录格式 SKILL.md + references/ + parent 层级', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-skills-'));
  try {
    fs.mkdirSync(path.join(dir, 'discovery', 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'discovery', 'SKILL.md'),
      '---\nname: discovery\ndescription: root\n---\nroot body',
    );
    fs.writeFileSync(path.join(dir, 'discovery', 'references', 'recency.md'), '# Recency\n详情');
    fs.mkdirSync(path.join(dir, 'child'));
    fs.writeFileSync(
      path.join(dir, 'child', 'SKILL.md'),
      '---\nname: child\ndescription: child\nparent: discovery\n---\nchild body',
    );
    const registry = loadSkills(dir);
    assert.equal(registry.get('child')?.parent, 'discovery');
    assert.deepEqual(registry.childrenOf('discovery').map((skill) => skill.name), ['child']);
    assert.deepEqual(registry.getReference('discovery', 'references/recency.md'), {
      content: '# Recency\n详情',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadSkills：references 的 symlink 逃逸被拒绝', () => {
  const skillRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-symlink-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-outside-'));
  try {
    fs.mkdirSync(path.join(skillRoot, 'skill', 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(skillRoot, 'skill', 'SKILL.md'),
      '---\nname: s\ndescription: s\n---\nbody',
    );
    fs.writeFileSync(path.join(outside, 'secret.md'), 'outside secret');
    fs.symlinkSync(
      path.join(outside, 'secret.md'),
      path.join(skillRoot, 'skill', 'references', 'escape.md'),
    );
    const registry = loadSkills(skillRoot);
    assert.match(
      (registry.getReference('s', 'references/escape.md') as { error: string }).error,
      /越界/,
    );
    assert.match(
      (registry.getReference('s', '../SKILL.md') as { error: string }).error,
      /references/,
    );
  } finally {
    fs.rmSync(skillRoot, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('loadSkills：SKILL.md 与 reference 超限时截断并带标记', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-kit-caps-'));
  try {
    fs.mkdirSync(path.join(dir, 'big', 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'big', 'SKILL.md'),
      `---\nname: big\ndescription: big\n---\n${'x'.repeat(500)}`,
    );
    fs.writeFileSync(path.join(dir, 'big', 'references', 'long.md'), 'y'.repeat(500));
    const registry = loadSkills(dir, { maxSkillBytes: 100, maxReferenceBytes: 100 });
    assert.match(registry.get('big')!.content, /内容已截断/);
    const ref = registry.getReference('big', 'references/long.md') as { content: string };
    assert.match(ref.content, /内容已截断/);
    assert.ok(Buffer.byteLength(ref.content) < 500);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
