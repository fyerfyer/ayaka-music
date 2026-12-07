import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KnowledgeCache } from './cache.js';

test('KnowledgeCache：内存命中、磁盘跨实例读取、delete', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-kb-cache-'));
  try {
    const cache = new KnowledgeCache(dir, 60_000);
    cache.set('key', { value: 1 });
    assert.deepEqual(cache.get<{ value: number }>('key'), { value: 1 });

    const second = new KnowledgeCache(dir, 60_000);
    assert.deepEqual(second.get<{ value: number }>('key'), { value: 1 });

    second.delete('key');
    assert.equal(second.get('key'), null);
    assert.equal(new KnowledgeCache(dir, 60_000).get('key'), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('KnowledgeCache：无目录时只走内存', () => {
  const cache = new KnowledgeCache(null, 60_000);
  cache.set('x', 1);
  assert.equal(cache.get('x'), 1);
  assert.equal(cache.get('missing'), null);
});
