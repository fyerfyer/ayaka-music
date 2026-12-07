import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import pino, { type Logger } from 'pino';
import { getConfig } from '../config/index.js';

/** 日志文件保留天数（dataDir/logs/ayaka-YYYY-MM-DD.log） */
const LOG_RETENTION_DAYS = 7;

function cleanupOldLogs(logDir: string): void {
  try {
    const cutoff = Date.now() - LOG_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    for (const file of fs.readdirSync(logDir)) {
      if (!file.startsWith('ayaka-') || !file.endsWith('.log')) continue;
      const full = path.join(logDir, file);
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
    }
  } catch {
    // 清理失败不影响启动
  }
}

let root: Logger | null = null;
const children = new Map<string, Logger>();

function createRootLogger(): Logger {
  const cfg = getConfig();
  const logDir = cfg.paths.logsDir;
  fs.mkdirSync(logDir, { recursive: true });
  cleanupOldLogs(logDir);
  const day = new Date().toISOString().slice(0, 10);
  // multistream 每条流要显式给 level（默认 'info' 会把 debug 再滤掉）；用 trace 让根 logger 的 level 做唯一闸门
  const streams: pino.StreamEntry[] = [
    // 同步写盘：本机私用服务日志量小，优先保证崩溃/退出前日志不丢
    { level: 'trace', stream: pino.destination({ dest: path.join(logDir, `ayaka-${day}.log`), sync: true, mkdir: true }) },
  ];
  // dev 终端彩色输出；pino-pretty 仅 devDependency，未安装（生产）时回退原始 JSON
  const wantPretty =
    process.env.AYAKA_LOG_PRETTY === '1' ||
    (process.env.AYAKA_LOG_PRETTY === undefined && process.stdout.isTTY === true);
  let stdoutStream: NodeJS.WritableStream = process.stdout;
  if (wantPretty) {
    try {
      const require = createRequire(import.meta.url);
      const buildPretty = require('pino-pretty') as (opts?: { colorize?: boolean }) => NodeJS.WritableStream;
      stdoutStream = buildPretty({ colorize: true });
    } catch {
      // pino-pretty 未安装：保持原始 JSON 输出
    }
  }
  streams.unshift({ level: 'trace', stream: stdoutStream });
  return pino({ level: cfg.app.logLevel }, pino.multistream(streams));
}

function childLogger(module: string): Logger {
  let logger = children.get(module);
  if (!logger) {
    if (!root) root = createRootLogger();
    logger = root.child({ module });
    children.set(module, logger);
  }
  return logger;
}

/**
 * 按模块名取子 logger（{module:'player'} 会进每条日志）。
 * 返回惰性代理：模块 import 期间不会创建 logger，确保 main() 先加载 YAML，
 * dataDir / log_level 来自配置文件而不是 import 时的默认值。
 */
export function getLogger(module: string): Logger {
  return new Proxy({} as Logger, {
    get(_target, prop) {
      const logger = childLogger(module);
      const value = Reflect.get(logger, prop, logger);
      return typeof value === 'function' ? value.bind(logger) : value;
    },
  });
}
