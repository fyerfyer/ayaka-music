import type Database from 'better-sqlite3';
import type { DB } from '../store.js';

/**
 * 按 DB 实例缓存的 prepared statement。
 *
 * better-sqlite3 的 prepare 有编译开销；播放队列快照、历史、下载、歌词等热路径
 * 每次调用都会重复 prepare 同一条 SQL。SQLite 语句在 schema 变化后会自动重编译，
 * 因此进程生命周期内可安全复用。WeakMap 保证 DB 关闭后缓存随实例回收。
 */
const statementsByDb = new WeakMap<DB, Map<string, Database.Statement>>();

export function prepareCached(db: DB, sql: string): Database.Statement {
  let statements = statementsByDb.get(db);
  if (!statements) {
    statements = new Map();
    statementsByDb.set(db, statements);
  }
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

/** 单测用：清掉某个 DB 的语句缓存（验证复用/隔离，或模拟 schema 重建）。 */
export function resetPreparedStatements(db: DB): void {
  statementsByDb.delete(db);
}
