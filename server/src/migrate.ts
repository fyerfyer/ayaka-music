#!/usr/bin/env node
/**
 * 独立数据库迁移 CLI（不启动 HTTP 服务，compose 一次性任务亦可调用）：
 *   pnpm --filter @ayaka-music-pipe/server db:migrate -- <cmd>
 *   dev:  tsx src/migrate.ts <cmd>   /  prod:  node dist/migrate.js <cmd>
 * 命令：up（默认，升到最新）| down（回滚一版）| to <N> | status
 */
import Database from 'better-sqlite3';
import { ensureDirs, getDbPath, loadConfig } from './config/index.js';
import { loadMigrations, migrate } from './core/store.js';

try {
  loadConfig();
  ensureDirs();
} catch (err) {
  console.error(`配置加载失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

const raw = process.argv.slice(2);
if (raw[0] === '--') raw.shift(); // pnpm db:migrate -- <cmd> 会把分隔符透传进来
const [cmd = 'up', arg] = raw;

const db = new Database(getDbPath());
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const current = (): number => db.pragma('user_version', { simple: true }) as number;
const before = current();

switch (cmd) {
  case 'up': {
    const to = migrate(db);
    console.log(`migrated ${before} -> ${to}`);
    break;
  }
  case 'down': {
    const prev = Math.max(0, ...loadMigrations().filter((m) => m.version < before).map((m) => m.version));
    const to = migrate(db, prev);
    console.log(`migrated ${before} -> ${to}`);
    break;
  }
  case 'to': {
    const target = Number(arg);
    if (!Number.isInteger(target) || target < 0) {
      console.error(`非法目标版本: ${arg}`);
      process.exitCode = 1;
      break;
    }
    const to = migrate(db, target);
    console.log(`migrated ${before} -> ${to}`);
    break;
  }
  case 'status': {
    const latest = loadMigrations().at(-1)?.version ?? 0;
    console.log(`version ${before} (latest ${latest})`);
    break;
  }
  default: {
    console.error(`未知命令: ${cmd}（可用 up / down / to <N> / status）`);
    process.exitCode = 1;
  }
}

db.close();
