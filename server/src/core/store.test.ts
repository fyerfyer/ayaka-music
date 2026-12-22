import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadMigrations, migrate, openStore } from './store.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

function tables(db: Database.Database): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map(
    (r) => r.name,
  );
}

test('loadMigrations：磁盘文件成对加载、按版本排序', () => {
  const migrations = loadMigrations(MIGRATIONS_DIR);
  assert.equal(migrations.length, 30);
  assert.equal(migrations[0]!.version, 1);
  assert.ok(migrations[0]!.up.includes('CREATE TABLE tracks'));
  assert.ok(migrations[0]!.down.includes('DROP TABLE'));
  assert.equal(migrations[1]!.version, 2);
  assert.ok(migrations[1]!.up.includes('CREATE TABLE lyrics'));
  assert.equal(migrations[3]!.version, 4);
  assert.ok(migrations[2]!.up.includes('CREATE TABLE agent_threads'));
  assert.ok(migrations[2]!.down.includes('DROP TABLE agent_messages'));
  assert.ok(migrations[3]!.up.includes('PRIMARY KEY (thread_id, id)'));
  assert.equal(migrations[4]!.version, 5);
  assert.ok(migrations[4]!.up.includes('offset_ms'));
  assert.ok(migrations[4]!.down.includes('DROP COLUMN'));
  assert.equal(migrations[5]!.version, 6);
  assert.ok(migrations[5]!.up.includes('align_matched'));
  assert.ok(migrations[5]!.down.includes('DROP COLUMN'));
  assert.equal(migrations[6]!.version, 7);
  assert.ok(migrations[6]!.up.includes('parent_id'));
  assert.ok(migrations[6]!.up.includes('ai-sdk/v6'));
  assert.ok(migrations[6]!.down.includes('json_extract'));
  assert.ok(migrations[6]!.up.includes('CREATE TABLE agent_runs'));
  assert.ok(migrations[6]!.down.includes('DROP TABLE'));
  assert.equal(migrations[7]!.version, 8);
  assert.ok(migrations[7]!.up.includes('DROP TABLE IF EXISTS settings'));
  assert.ok(migrations[7]!.down.includes('CREATE TABLE settings'));
  assert.equal(migrations[8]!.version, 9);
  assert.ok(migrations[8]!.up.includes("source = 'netease-cross'"));
  assert.equal(migrations[9]!.version, 10);
  assert.ok(migrations[9]!.up.includes('toolset_hash'));
  assert.ok(migrations[9]!.down.includes('DROP COLUMN'));
  assert.equal(migrations[17]!.version, 18);
  assert.ok(migrations[17]!.up.includes('CREATE TABLE subscriptions'));
  assert.ok(migrations[17]!.down.includes('DROP TABLE IF EXISTS subscriptions'));
  assert.equal(migrations[18]!.version, 19);
  assert.ok(migrations[18]!.up.includes('playable'));
  assert.equal(migrations[19]!.version, 20);
  assert.ok(migrations[19]!.up.includes('DROP TABLE IF EXISTS recommendation_items'));
  assert.equal(migrations[21]!.version, 22);
  assert.ok(migrations[20]!.up.includes('bootstrap_done'));
  assert.equal(migrations[22]!.version, 23);
  assert.ok(migrations[22]!.up.includes('CREATE TABLE local_files'));
  assert.ok(migrations[22]!.down.includes('DROP TABLE IF EXISTS local_files'));
  assert.equal(migrations[23]!.version, 24);
  assert.ok(migrations[23]!.up.includes('lyrics_match_feedback'));
  assert.ok(migrations[23]!.up.includes('match_confidence'));
  assert.equal(migrations[24]!.version, 25);
  assert.ok(migrations[24]!.up.includes('DROP COLUMN verdicts_json'));
  assert.equal(migrations[25]!.version, 26);
  assert.ok(migrations[25]!.up.includes('embedded_json'));
  assert.ok(migrations[25]!.up.includes('metadata_scanned'));
  assert.equal(migrations[26]!.version, 27);
  assert.ok(migrations[26]!.up.includes('idx_subscription_updates_duplicate'));
  assert.ok(migrations[26]!.down.includes('DROP INDEX'));
  assert.equal(migrations[27]!.version, 28);
  assert.ok(migrations[27]!.up.includes('CREATE TABLE IF NOT EXISTS player_state'));
  assert.ok(migrations[27]!.down.includes('DROP TABLE IF EXISTS player_state'));
  assert.equal(migrations[28]!.version, 29);
  assert.ok(migrations[28]!.up.includes('last_input_tokens'));
  assert.ok(migrations[28]!.down.includes('DROP COLUMN'));
  assert.equal(migrations[29]!.version, 30);
  assert.ok(migrations[29]!.up.includes('cache_read_tokens'));
  assert.ok(migrations[29]!.up.includes('model_output_bytes'));
  assert.ok(migrations[29]!.down.includes('DROP COLUMN'));
});

test('loadMigrations：缺回滚脚本抛错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-mig-'));
  fs.writeFileSync(path.join(dir, '0001_a.up.sql'), 'SELECT 1;');
  assert.throws(() => loadMigrations(dir), /缺少回滚脚本/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('migrate：up/down/status 往返，user_version 逐步落', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-db-'));
  const dbPath = path.join(dir, 't.db');
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  assert.equal(db.pragma('user_version', { simple: true }), 0);
  migrate(db, null, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 30);
  assert.deepEqual(
    tables(db).sort(),
    ['agent_messages', 'agent_runs', 'agent_steps', 'agent_threads', 'downloads', 'history', 'interaction_events', 'local_files', 'lyric_alignments', 'lyrics', 'lyrics_match_cache', 'lyrics_match_feedback', 'player_state', 'playlist_items', 'playlists', 'subscription_groups', 'subscription_updates', 'subscriptions', 'track_audio_profiles', 'track_feedback', 'tracks'],
  );

  // 回滚到 0：表清空、版本归零
  migrate(db, 0, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 0);
  assert.deepEqual(tables(db), []);

  // 再升回最新（逐步：1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10）
  migrate(db, 1, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 1);
  assert.equal(tables(db).length, 6);

  migrate(db, 2, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 2);
  assert.equal(tables(db).length, 7);

  migrate(db, 3, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 3);
  assert.equal(tables(db).length, 9);

  migrate(db, 4, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 4);
  assert.equal(tables(db).length, 9, 'v4 为表重建，表数量不变');
  const pk = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_messages'").get() as { sql: string };
  assert.ok(pk.sql.includes('PRIMARY KEY (thread_id, id)'));

  migrate(db, 5, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 5);
  const lyricCols = db.prepare("SELECT sql FROM sqlite_master WHERE name='lyrics'").get() as { sql: string };
  assert.ok(lyricCols.sql.includes('offset_ms'));

  migrate(db, 6, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 6);
  const lyricCols6 = db.prepare("SELECT sql FROM sqlite_master WHERE name='lyrics'").get() as { sql: string };
  assert.ok(lyricCols6.sql.includes('align_matched'));
  assert.ok(lyricCols6.sql.includes('align_total'));

  migrate(db, 7, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 7);
  const messageCols = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_messages'").get() as { sql: string };
  assert.ok(messageCols.sql.includes('parent_id'));
  assert.ok(messageCols.sql.includes('format'));
  assert.ok(messageCols.sql.includes('content'));
  assert.ok(!messageCols.sql.includes(' role '), 'v7 应删除旧 role 列');

  migrate(db, 8, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 8);
  assert.ok(!tables(db).includes('settings'), 'v8 应删除旧 settings 表');

  // v9：清空旧版跨源歌词缓存（不可逆清理）
  db.prepare("INSERT INTO lyrics (platform, id, source, lrc) VALUES ('bilibili', 'BVold', 'netease-cross', '[00:01.00]旧缓存')").run();
  migrate(db, 9, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 9);
  const crossRows = db.prepare("SELECT COUNT(*) AS c FROM lyrics WHERE source = 'netease-cross'").get() as { c: number };
  assert.equal(crossRows.c, 0, 'v9 应清空跨源歌词缓存');

  // v10：agent_runs 增加 toolset_hash
  migrate(db, 10, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 10);
  const runCols = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").get() as { sql: string };
  assert.ok(runCols.sql.includes('toolset_hash'));

  // v30：trace 增加 cache/reasoning/预算/输出字节列
  migrate(db, 30, MIGRATIONS_DIR);
  const runCols30 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").get() as { sql: string };
  assert.ok(runCols30.sql.includes('cache_read_tokens'));
  assert.ok(runCols30.sql.includes('context_budget_tokens'));
  const stepCols30 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_steps'").get() as { sql: string };
  assert.ok(stepCols30.sql.includes('model_output_bytes'));
  migrate(db, 29, MIGRATIONS_DIR);
  const runCols29 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").get() as { sql: string };
  assert.ok(runCols29.sql.includes('last_input_tokens'));
  assert.ok(!runCols29.sql.includes('cache_read_tokens'));
  migrate(db, 28, MIGRATIONS_DIR);
  const runCols28 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").get() as { sql: string };
  assert.ok(!runCols28.sql.includes('last_input_tokens'));

  // v10 回滚一步：移除 toolset_hash
  migrate(db, 9, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 9);
  const runCols9 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").get() as { sql: string };
  assert.ok(!runCols9.sql.includes('toolset_hash'));

  // v9 回滚一步：no-op
  migrate(db, 8, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 8);

  // v8 回滚一步：恢复 settings 表
  migrate(db, 7, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 7);
  assert.ok(tables(db).includes('settings'));

  // v7 回滚一步：恢复 parts 行格式
  migrate(db, 6, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 6);
  const messageCols6 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_messages'").get() as { sql: string };
  assert.ok(messageCols6.sql.includes('parts'));
  assert.ok(!messageCols6.sql.includes('parent_id'));

  // v6 回滚一步：对齐质量列被移除
  migrate(db, 5, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 5);
  const lyricCols5 = db.prepare("SELECT sql FROM sqlite_master WHERE name='lyrics'").get() as { sql: string };
  assert.ok(!lyricCols5.sql.includes('align_matched'));

  // v5 回滚一步：offset_ms 列被移除
  migrate(db, 4, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 4);
  const lyricCols4 = db.prepare("SELECT sql FROM sqlite_master WHERE name='lyrics'").get() as { sql: string };
  assert.ok(!lyricCols4.sql.includes('offset_ms'));

  // v4 回滚一步：回到 v3 的全局主键
  migrate(db, 3, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 3);
  const pk3 = db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_messages'").get() as { sql: string };
  assert.ok(pk3.sql.includes('TEXT PRIMARY KEY'), '回到 v3 全局主键');

  // v3 回滚一步：两张 assistant 表被删掉
  migrate(db, 2, MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 2);
  assert.ok(!tables(db).includes('agent_threads'));
  assert.ok(!tables(db).includes('agent_messages'));

  // 目标即当前：幂等无操作
  migrate(db, 2, MIGRATIONS_DIR);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('openStore：默认迁移到最新且重复打开幂等', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ayaka-open-'));
  const db = openStore(path.join(dir, 't.db'), MIGRATIONS_DIR);
  assert.equal(db.pragma('user_version', { simple: true }), 30);
  db.close();
  const db2 = openStore(path.join(dir, 't.db'), MIGRATIONS_DIR);
  assert.equal(db2.pragma('user_version', { simple: true }), 30);
  db2.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
