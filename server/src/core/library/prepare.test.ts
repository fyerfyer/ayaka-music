import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { prepareCached, resetPreparedStatements } from './prepare.js';

test('prepareCached：同 DB 同 SQL 复用同一 statement，不同 DB 互不复用', () => {
  const dbA = new Database(':memory:');
  const dbB = new Database(':memory:');
  dbA.exec('CREATE TABLE t (id INTEGER)');
  dbB.exec('CREATE TABLE t (id INTEGER)');

  const first = prepareCached(dbA, 'SELECT * FROM t WHERE id = ?');
  const second = prepareCached(dbA, 'SELECT * FROM t WHERE id = ?');
  assert.equal(first, second, '重复调用必须命中同一 statement');

  const otherSql = prepareCached(dbA, 'SELECT COUNT(*) AS c FROM t');
  assert.notEqual(otherSql, first, '不同 SQL 各自缓存');

  const fromB = prepareCached(dbB, 'SELECT * FROM t WHERE id = ?');
  assert.notEqual(fromB, first, '不同 DB 实例不得共享 statement');

  resetPreparedStatements(dbA);
  const afterReset = prepareCached(dbA, 'SELECT * FROM t WHERE id = ?');
  assert.notEqual(afterReset, first, 'reset 后必须重新 prepare');
  assert.equal(afterReset.database, dbA);

  dbA.close();
  dbB.close();
});
