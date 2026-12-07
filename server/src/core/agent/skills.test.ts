import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSkills, parseSkillMarkdown } from './skills.js';

test('parseSkillMarkdown：解析 frontmatter name/description 与正文', () => {
  const skill = parseSkillMarkdown(
    '---\nname: test-skill\ndescription: 一个测试技能\n---\n\n# 正文\n内容',
    'fallback.md',
  );
  assert.equal(skill.name, 'test-skill');
  assert.equal(skill.description, '一个测试技能');
  assert.equal(skill.content, '# 正文\n内容');
});

test('parseSkillMarkdown：缺 frontmatter 时用文件名兜底', () => {
  const skill = parseSkillMarkdown('# 只有正文', 'no-front.md');
  assert.equal(skill.name, 'no-front');
  assert.equal(skill.description, '');
  assert.equal(skill.content, '# 只有正文');
});

test('loadSkills：读取目录内 .md，未知 skill 返回 null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-skills-'));
  try {
    fs.writeFileSync(path.join(dir, 'b.md'), '---\nname: b\ndescription: B\n---\nB body');
    fs.writeFileSync(path.join(dir, 'a.md'), '---\nname: a\ndescription: A\n---\nA body');
    fs.writeFileSync(path.join(dir, 'ignore.txt'), 'x');
    const registry = loadSkills(dir);
    assert.deepEqual(registry.list(), [
      { name: 'a', description: 'A' },
      { name: 'b', description: 'B' },
    ]);
    assert.equal(registry.get('a')?.content, 'A body');
    assert.equal(registry.get('missing'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadSkills：目录格式 SKILL.md + references/ + parent 层级', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-skills-dir-'));
  try {
    fs.mkdirSync(path.join(dir, 'discovery', 'references'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'discovery', 'SKILL.md'),
      '---\nname: discovery\ndescription: root\n---\nroot body',
    );
    fs.writeFileSync(path.join(dir, 'discovery', 'references', 'recency.md'), '# Recency\n详情');
    fs.mkdirSync(path.join(dir, 'vocaloid-covers'));
    fs.writeFileSync(
      path.join(dir, 'vocaloid-covers', 'SKILL.md'),
      '---\nname: vocaloid-covers\ndescription: child\nparent: discovery\n---\nchild body',
    );
    // references 里的 md 不是独立 skill。
    fs.writeFileSync(path.join(dir, 'discovery', 'references', 'SKILL.md'), 'not a skill');
    const registry = loadSkills(dir);
    assert.equal(registry.get('discovery')?.parent, undefined);
    assert.equal(registry.get('vocaloid-covers')?.parent, 'discovery');
    assert.deepEqual(registry.childrenOf('discovery').map((s) => s.name), ['vocaloid-covers']);
    assert.deepEqual(registry.get('discovery')?.references, [
      { path: 'references/recency.md', title: 'recency' },
    ]);
    assert.deepEqual(registry.getReference('discovery', 'references/recency.md'), {
      content: '# Recency\n详情',
    });
    assert.match(
      (registry.getReference('discovery', '../secret.md') as { error: string }).error,
      /references/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loadSkills：多目录按顺序加载，同名后者覆盖前者', () => {
  const builtin = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-skills-builtin-'));
  const user = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-skills-user-'));
  try {
    fs.writeFileSync(
      path.join(builtin, 'anime.md'),
      '---\nname: anime-season\ndescription: builtin\n---\nbuiltin body',
    );
    fs.writeFileSync(
      path.join(builtin, 'only-builtin.md'),
      '---\nname: only-builtin\ndescription: builtin only\n---\nx',
    );
    fs.writeFileSync(
      path.join(user, 'anime.md'),
      '---\nname: anime-season\ndescription: user override\n---\nuser body',
    );
    const registry = loadSkills([builtin, user]);
    assert.deepEqual(registry.list(), [
      { name: 'anime-season', description: 'user override' },
      { name: 'only-builtin', description: 'builtin only' },
    ]);
    assert.equal(registry.get('anime-season')?.content, 'user body');
  } finally {
    fs.rmSync(builtin, { recursive: true, force: true });
    fs.rmSync(user, { recursive: true, force: true });
  }
});

test('loadSkills：scripts/ 作为附带资源加载，不进入正文', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-skills-scripts-'));
  try {
    fs.mkdirSync(path.join(dir, 'discovery', 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'discovery', 'SKILL.md'),
      '---\nname: discovery\ndescription: root\n---\nroot body',
    );
    fs.writeFileSync(path.join(dir, 'discovery', 'scripts', 'analyze.py'), 'print(1)');
    const registry = loadSkills(dir);
    assert.deepEqual(registry.get('discovery')?.scripts, [
      { path: 'scripts/analyze.py', title: 'analyze.py' },
    ]);
    assert.equal(registry.get('discovery')?.content, 'root body');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
