import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computePromptVersion, renderPromptTemplate, validatePromptContext } from './prompt.js';

test('renderPromptTemplate：替换占位符，未知占位符报错', () => {
  assert.equal(renderPromptTemplate('a {{date}} b', { date: '2026-11-19' }), 'a 2026-11-19 b');
  assert.throws(() => renderPromptTemplate('{{nope}}', {}), /未知 prompt 占位符/);
});

test('computePromptVersion：随 skill 正文变化', () => {
  const base = {
    template: 'hi {{date}}',
    assemblySource: 'build()',
    skills: [{ name: 's', description: 'd', content: 'old' }],
  };
  const a = computePromptVersion(base);
  const b = computePromptVersion({
    ...base,
    skills: [{ name: 's', description: 'd', content: 'new' }],
  });
  assert.notEqual(a, b);
  assert.match(a, /^p[0-9a-f]{12}$/);
});

test('validatePromptContext：重复工具与悬空 parent 只告警', () => {
  const warnings = validatePromptContext({
    tools: [
      { id: 'x', summary: 'a' },
      { id: 'x', summary: 'b' },
      { id: 'y', summary: '' },
    ],
    skills: [
      { name: 'root', description: 'r' },
      { name: 'child', description: 'c', parent: 'missing' },
    ],
  });
  assert.ok(warnings.some((warning) => warning.code === 'duplicate-tool'));
  assert.ok(warnings.some((warning) => warning.code === 'empty-tool-summary'));
  assert.ok(warnings.some((warning) => warning.code === 'dangling-skill-parent'));
});
