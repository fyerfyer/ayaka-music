import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
      '---\nname: anime\ndescription: builtin\n---\nbuiltin body',
    );
    fs.writeFileSync(
      path.join(builtin, 'only-builtin.md'),
      '---\nname: only-builtin\ndescription: builtin only\n---\nx',
    );
    fs.writeFileSync(
      path.join(user, 'anime.md'),
      '---\nname: anime\ndescription: user override\n---\nuser body',
    );
    const registry = loadSkills([builtin, user]);
    assert.deepEqual(registry.list(), [
      { name: 'anime', description: 'user override' },
      { name: 'only-builtin', description: 'builtin only' },
    ]);
    assert.equal(registry.get('anime')?.content, 'user body');
  } finally {
    fs.rmSync(builtin, { recursive: true, force: true });
    fs.rmSync(user, { recursive: true, force: true });
  }
});

test('内置 Skills：music-domains 领域层级与无悬空引用', () => {
  const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../assets/skills');
  const registry = loadSkills(assets);
  assert.ok(registry.get('music-domains'), '应有 music-domains 根 Skill');
  assert.equal(registry.get('music-domains')?.parent, undefined);
  assert.deepEqual(
    registry
      .childrenOf('music-domains')
      .map((skill) => skill.name)
      .sort(),
    ['anime', 'galgame', 'girl-band', 'jpop', 'love-live', 'vocaloid-covers'],
  );
  for (const removed of ['discography', 'taste-profile', 'japanese-music-discovery', 'anime-season']) {
    assert.equal(registry.get(removed), null, `${removed} 不应再作为 Skill 存在`);
  }
  for (const skill of registry.skills) {
    if (skill.parent) {
      assert.ok(registry.get(skill.parent), `Skill ${skill.name} 的 parent ${skill.parent} 必须存在`);
    }
  }
  assert.deepEqual(registry.get('discovery')?.references, []);
  assert.equal(registry.get('similar-music')?.parent, undefined);
  assert.equal(registry.get('podcast-subscription')?.parent, undefined);
  assert.match(registry.get('music-domains')?.content ?? '', /collect_tracks/);
  assert.match(registry.get('music-domains')?.content ?? '', /完整目录/);
  assert.match(registry.get('galgame')?.content ?? '', /present_recommendations/);
  assert.match(registry.get('galgame')?.content ?? '', /纯k|ニコカラ/);
  assert.ok(
    (registry.get('music-domains')?.content.length ?? 0) < 4096,
    'music-domains 应保持精简',
  );
  assert.ok(
    (registry.get('discovery')?.content.length ?? 0) < 4096,
    'discovery 应保持精简',
  );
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


test('内置资产不再引用已删除的 Skill/reference 名称', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const stale = /anime-season|japanese-music-discovery|discovery\/references|selection\.md|query-planning\.md|query-budget\.md/;
  const paths: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'scripts') continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        paths.push(full);
      }
    }
  };
  for (const dir of ['assets/skills', 'assets/prompts', 'assets/taste']) {
    walk(path.join(root, dir));
  }
  paths.push(
    ...['collect-tracks.ts', 'load-skill.ts', 'external-search.ts', 'web-search.ts'].map((file) =>
      path.join(root, 'server/src/core/agent/tools', file),
    ),
  );
  for (const file of paths) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, stale, `残留旧 Skill/reference 引用：${file}`);
  }
});
