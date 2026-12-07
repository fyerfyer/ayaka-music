import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { getDbPath } from '../config/index.js';

export type DB = Database.Database;

export interface Migration {
  version: number;
  up: string;
  down: string;
}

/**
 * migration 文件目录：默认取包根下 migrations/（dev 的 src/core 与
 * 构建产物的 dist/core 都解析到 server/migrations，已验证）；
 * 可用 AYAKA_MIGRATIONS_DIR 覆盖（如容器内挂载）。
 */
const defaultMigrationsDir =
  process.env.AYAKA_MIGRATIONS_DIR ??
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

/** 读取 migrations 目录：NNNN_name.up.sql 与 .down.sql 成对出现，按版本号排序。 */
export function loadMigrations(migrationsDir: string = defaultMigrationsDir): Migration[] {
  const upFiles = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.up.sql')).sort();
  if (upFiles.length === 0) throw new Error(`migrations 目录为空: ${migrationsDir}`);
  return upFiles.map((upFile) => {
    const match = upFile.match(/^(\d+)_/);
    if (!match) throw new Error(`migration 文件名须以数字版本前缀开头（如 0001_init）: ${upFile}`);
    const version = Number(match[1]);
    const base = upFile.replace(/\.up\.sql$/, '');
    const downPath = path.join(migrationsDir, `${base}.down.sql`);
    if (!fs.existsSync(downPath)) throw new Error(`缺少回滚脚本: ${base}.down.sql`);
    return {
      version,
      up: fs.readFileSync(path.join(migrationsDir, upFile), 'utf8'),
      down: fs.readFileSync(downPath, 'utf8'),
    };
  }).sort((a, b) => a.version - b.version);
}

/**
 * 迁移数据库到目标版本：target 为 null 升到最新，小于当前版本时应用回滚。
 * 每一步在事务内执行并落 user_version；版本号须连续（1..N）。
 */
export function migrate(db: DB, target: number | null = null, migrationsDir?: string): number {
  const migrations = loadMigrations(migrationsDir);
  const current = db.pragma('user_version', { simple: true }) as number;
  const goal = target ?? (migrations[migrations.length - 1]?.version ?? 0);
  if (goal === current) return current;

  const apply = (sql: string, to: number): void => {
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${to}`);
    })();
  };

  if (goal > current) {
    for (const m of migrations) {
      if (m.version > current && m.version <= goal) apply(m.up, m.version);
    }
  } else {
    for (const m of [...migrations].reverse()) {
      if (m.version <= current && m.version > goal) {
        const prev = Math.max(0, ...migrations.filter((x) => x.version < m.version).map((x) => x.version));
        apply(m.down, prev);
      }
    }
  }
  return goal;
}

/** 打开 SQLite 并迁移到最新版本。 */
export function openStore(dbPath: string = getDbPath(), migrationsDir?: string): DB {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db, null, migrationsDir);
  return db;
}

/**
 * Fastify 默认对 content-type: application/json 的空请求体抛 FST_ERR_CTP_EMPTY_JSON_BODY（400）。
 * 前端旧版客户端给无 body 的请求也带该头（如 DELETE），此处放宽：空体按 undefined 处理。
 */
export function tolerateEmptyJsonBody(app: FastifyInstance): void {
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    if (typeof body !== 'string' || body.trim() === '') return done(null, undefined);
    try {
      done(null, JSON.parse(body));
    } catch (err) {
      done(err as Error);
    }
  });
}
