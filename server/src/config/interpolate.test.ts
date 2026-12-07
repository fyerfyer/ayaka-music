import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from 'yaml';
import { ConfigInterpolationError, interpolateDocument, interpolateString } from './interpolate.js';

test('interpolateString：${VAR} / :- / - / :? / ? / $$', () => {
  const env = { SET: 'value', EMPTY: '' };
  assert.equal(interpolateString('${SET}', env).value, 'value');
  assert.equal(interpolateString('${MISSING}', env).value, '');
  assert.equal(interpolateString('${MISSING:-fallback}', env).value, 'fallback');
  assert.equal(interpolateString('${EMPTY:-fallback}', env).value, 'fallback');
  assert.equal(interpolateString('${EMPTY-fallback}', env).value, '');
  assert.equal(interpolateString('${MISSING-fallback}', env).value, 'fallback');
  assert.equal(interpolateString('cost $$5', env).value, 'cost $5');
  assert.equal(interpolateString('${SET}/${SET}', env).vars.length, 1);
  assert.throws(() => interpolateString('${MISSING:?请设置 KEY}', env), /请设置 KEY/);
  assert.throws(() => interpolateString('${MISSING?required}', env), /required/);
  assert.throws(() => interpolateString('${1BAD}', env), /变量名非法/);
  assert.throws(() => interpolateString('${MISSING', env), /未闭合/);
});

test('interpolateDocument：只替换标量值，不碰 key 与注释', () => {
  const doc = parseDocument([
    '# keep ${KEY} in comment',
    '${KEY}: value',
    'ai:',
    '  api_key: ${KEY}',
    '  note: "prefix $$ ${KEY}"',
    'sources:',
    '  demo:',
    '    list:',
    '      - ${KEY}',
  ].join('\n'));
  const result = interpolateDocument(doc, { KEY: 'sk-test' });
  const obj = doc.toJS() as Record<string, unknown>;
  assert.deepEqual(obj, {
    '${KEY}': 'value',
    ai: { api_key: 'sk-test', note: 'prefix $ sk-test' },
    sources: { demo: { list: ['sk-test'] } },
  });
  assert.deepEqual(result.varsByPath.get('ai.api_key'), ['KEY']);
  assert.deepEqual(result.varsByPath.get('sources.demo.list.0'), ['KEY']);
  assert.match(doc.toString(), /# keep \$\{KEY\} in comment/);
});

test('interpolateDocument：错误信息带 YAML 路径', () => {
  const doc = parseDocument('ai:\n  api_key: ${MISSING:?密钥未设置}\n');
  assert.throws(
    () => interpolateDocument(doc, {}),
    (err: unknown) => err instanceof ConfigInterpolationError && /ai\.api_key/.test(err.message),
  );
});
