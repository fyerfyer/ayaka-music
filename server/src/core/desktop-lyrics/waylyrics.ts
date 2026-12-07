/**
 * Waylyrics 集成：D-Bus 信号/GAction、主题文件、用户级 systemd 生命周期。
 *
 * 标签信号走进程内 D-Bus，避免每行歌词 fork gdbus；只有 D-Bus 不可用时
 * 才回退到 gdbus（罕见路径）。GAction 也优先走 D-Bus，失败再回退。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Message, MessageType, sessionBus, type MessageBus } from '@jellybrick/dbus-next';
import { getLogger } from '../logging.js';
import { composeThemeCss } from './theme.js';

const logger = getLogger('desktop-lyrics');

export const WAYLYRICS_DEST = 'io.github.waylyrics.Waylyrics';
export const WAYLYRICS_PATH = '/io/github/waylyrics/Waylyrics';
export const WAYLYRICS_WINDOW_PATH = `${WAYLYRICS_PATH}/window/1`;
export const AYAKA_THEME_NAME = 'ayaka-font';
const SERVICE_NAME = 'ayaka-waylyrics.service';

export type WaylyricsAction =
  | 'reload-theme'
  | 'search-lyric'
  | 'switch-passthrough'
  | 'switch-decoration';

const BUILTIN_THEMES = new Set([
  '',
  'default',
  'default-dark',
  'default-light',
  'trans',
  'ocean',
  'full-box',
  'full-box-dark',
  'no-background',
  'waylyrics-minimal-theme',
  'ayaka',
  AYAKA_THEME_NAME,
]);

export function waylyricsConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const configHome = env.XDG_CONFIG_HOME?.trim() || path.join(env.HOME || os.homedir(), '.config');
  return path.join(configHome, 'waylyrics', 'config.toml');
}

export function waylyricsThemePath(env: NodeJS.ProcessEnv = process.env): string {
  const dataHome = env.XDG_DATA_HOME?.trim() || path.join(env.HOME || os.homedir(), '.local', 'share');
  return path.join(dataHome, 'waylyrics', '_themes', `${AYAKA_THEME_NAME}.css`);
}

export function waylyricsBinaryPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(env.HOME || os.homedir(), '.local', 'bin', 'waylyrics');
}

function execFileText(cmd: string, args: string[], timeout = 4_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}

/** 进程内 D-Bus：懒连接，失败后下次重试。 */
class WaylyricsDbus {
  private bus: MessageBus | null = null;
  private connecting: Promise<MessageBus> | null = null;

  private async connect(): Promise<MessageBus> {
    if (this.bus) return this.bus;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<MessageBus>((resolve, reject) => {
      const bus = sessionBus();
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        bus.disconnect();
        reject(new Error('D-Bus 连接超时'));
      }, 3_000);
      bus.once('connect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.bus = bus;
        resolve(bus);
      });
      (bus as unknown as { once(event: 'error', listener: (err: unknown) => void): void }).once(
        'error',
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.bus = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    }).finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private reset(): void {
    const bus = this.bus;
    this.bus = null;
    try {
      bus?.disconnect();
    } catch {
      // ignore
    }
  }

  async probe(): Promise<boolean> {
    try {
      const bus = await this.connect();
      const reply = await bus.call(
        new Message({
          type: MessageType.METHOD_CALL,
          destination: 'org.freedesktop.DBus',
          path: '/org/freedesktop/DBus',
          interface: 'org.freedesktop.DBus',
          member: 'NameHasOwner',
          signature: 's',
          body: [WAYLYRICS_DEST],
        }),
      );
      return reply?.body?.[0] === true;
    } catch {
      this.reset();
      return false;
    }
  }

  async emit(label: 'above' | 'below', text: string): Promise<boolean> {
    try {
      const bus = await this.connect();
      bus.send(
        new Message({
          type: MessageType.SIGNAL,
          path: WAYLYRICS_PATH,
          interface: WAYLYRICS_DEST,
          member: label === 'above' ? 'SetAboveLabel' : 'SetBelowLabel',
          signature: 's',
          body: [text],
        }),
      );
      return true;
    } catch (err) {
      this.reset();
      // 极少数 D-Bus 库不可用场景：回退一次 gdbus，保持功能可用。
      try {
        await execFileText('gdbus', [
          'emit',
          '--session',
          '--object-path',
          WAYLYRICS_PATH,
          '--signal',
          `${WAYLYRICS_DEST}.${label === 'above' ? 'SetAboveLabel' : 'SetBelowLabel'}`,
          text,
        ]);
        return true;
      } catch {
        logger.debug({ err }, 'Waylyrics 标签推送失败');
        return false;
      }
    }
  }

  async action(action: WaylyricsAction): Promise<boolean> {
    const windowAction = action === 'switch-passthrough' || action === 'switch-decoration';
    const objectPath = windowAction ? WAYLYRICS_WINDOW_PATH : WAYLYRICS_PATH;
    try {
      const bus = await this.connect();
      await bus.call(
        new Message({
          type: MessageType.METHOD_CALL,
          destination: WAYLYRICS_DEST,
          path: objectPath,
          interface: 'org.gtk.Actions',
          member: 'Activate',
          signature: 'sava{sv}',
          body: [action, [], {}],
        }),
      );
      return true;
    } catch (err) {
      this.reset();
      try {
        await execFileText('gdbus', [
          'call',
          '-e',
          '-d',
          WAYLYRICS_DEST,
          '-o',
          objectPath,
          '-m',
          'org.gtk.Actions.Activate',
          action,
          '[]',
          '{}',
        ]);
        return true;
      } catch {
        logger.debug({ err, action }, 'Waylyrics GAction 调用失败');
        return false;
      }
    }
  }

  close(): void {
    this.reset();
  }
}

export interface WaylyricsThemeStatus {
  themePath: string;
  themeExists: boolean;
  configTheme: string | null;
  /** true = 当前 config 使用内置/ayaka 主题，允许切换到 ayaka */
  canApply: boolean;
  customTheme: boolean;
}

export interface WaylyricsApplyResult extends WaylyricsThemeStatus {
  themeWritten: boolean;
  configChanged: boolean;
  restartRequired: boolean;
  reloaded: boolean;
  error?: string;
}

/**
 * Waylyrics 控制器：主题文件 + 配置 + 服务生命周期。
 * 播放桥只依赖这里的 pusher/probe/action，不直接碰文件或 systemd。
 */
export class WaylyricsController {
  private readonly dbus = new WaylyricsDbus();
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  get pusher(): (label: 'above' | 'below', text: string) => Promise<boolean> {
    return (label, text) => this.dbus.emit(label, text);
  }

  get probe(): () => Promise<boolean> {
    return () => this.dbus.probe();
  }

  action(action: WaylyricsAction): Promise<boolean> {
    return this.dbus.action(action);
  }

  themeStatus(): WaylyricsThemeStatus {
    const themePath = waylyricsThemePath(this.env);
    const configTheme = this.readTheme();
    const customTheme = configTheme !== null && !BUILTIN_THEMES.has(configTheme);
    return {
      themePath,
      themeExists: fs.existsSync(themePath),
      configTheme,
      canApply: !customTheme,
      customTheme,
    };
  }

  /**
   * 读取 Waylyrics 基础主题，在末尾追加字号覆盖，生成 ayaka-font.css。
   * 不改变基础主题的颜色/背景/间距；自定义主题不会被自动切换。
   */
  async applyTheme(input: {
    baseTheme: string;
    fontSize: number;
    secondaryFontSize: number;
  }): Promise<WaylyricsApplyResult> {
    const status = this.themeStatus();
    const base = this.readBaseTheme(input.baseTheme);
    if (!base) {
      return {
        ...status,
        themeWritten: false,
        configChanged: false,
        restartRequired: false,
        reloaded: false,
        error: `未找到 Waylyrics 基础主题 ${input.baseTheme}.css`,
      };
    }
    const css = composeThemeCss(base, {
      fontSize: input.fontSize,
      secondaryFontSize: input.secondaryFontSize,
    });
    let themeWritten = false;
    try {
      fs.mkdirSync(path.dirname(status.themePath), { recursive: true });
      const tmp = `${status.themePath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, css, 'utf8');
      fs.renameSync(tmp, status.themePath);
      themeWritten = true;
    } catch (err) {
      logger.warn({ err }, '写入 Waylyrics 字号覆盖主题失败');
    }

    let configChanged = false;
    if (status.canApply) configChanged = this.setTheme(AYAKA_THEME_NAME);
    const next = this.themeStatus();
    let reloaded = false;
    let restartRequired = false;
    if (configChanged) {
      // config.toml 只在启动时读取；正在运行则需要重启才能切换主题。
      restartRequired = true;
    } else if (themeWritten) {
      // 已经是 ayaka-font：运行时 CSS 重载即可，无需重启。
      reloaded = await this.action('reload-theme');
    }
    return {
      ...next,
      themeWritten,
      configChanged,
      restartRequired,
      reloaded,
    };
  }

  /** 在用户主题目录 / 安装目录中找基础主题；只允许文件名，不接受路径。 */
  private readBaseTheme(name: string): string | null {
    const clean = name.trim().replace(/\.css$/i, '');
    if (!clean || path.basename(clean) !== clean || clean.startsWith('.')) return null;
    const dataHome = this.env.XDG_DATA_HOME?.trim() || path.join(this.env.HOME || os.homedir(), '.local', 'share');
    const dirs = [
      path.dirname(waylyricsThemePath(this.env)),
      path.join(dataHome, 'waylyrics', 'themes'),
      '/usr/local/share/waylyrics/themes',
      '/usr/share/waylyrics/themes',
    ];
    for (const dir of dirs) {
      try {
        const file = path.join(dir, `${clean}.css`);
        if (fs.statSync(file).isFile()) return fs.readFileSync(file, 'utf8');
      } catch {
        // 继续找下一个目录
      }
    }
    return null;
  }

  private readTheme(): string | null {
    try {
      const text = fs.readFileSync(waylyricsConfigPath(this.env), 'utf8');
      const match = /^\s*theme\s*=\s*"([^"]*)"/m.exec(text);
      return match?.[1] ?? null;
    } catch {
      return null;
    }
  }

  private setTheme(theme: string): boolean {
    const configPath = waylyricsConfigPath(this.env);
    let text: string;
    try {
      text = fs.readFileSync(configPath, 'utf8');
    } catch {
      // Waylyrics 尚未生成配置：建一份被动模式配置，避免它自己连 MPRIS/搜词。
      text = [
        '# 由 ayaka-music-pipe 生成',
        'auto-connect = false',
        'skip-auto-search = true',
        'cache-lyrics = false',
        'show-default-text-on-idle = false',
        'show-lyric-on-pause = true',
        'lyric-search-source = []',
        '',
      ].join('\n');
    }
    if (new RegExp(`^\\s*theme\\s*=\\s*"${theme}"\\s*$`, 'm').test(text)) return false;
    const next = /^\s*theme\s*=\s*"[^"]*"\s*$/m.test(text)
      ? text.replace(/^\s*theme\s*=\s*"[^"]*"\s*$/m, `theme = "${theme}"`)
      : `${text.replace(/\s*$/, '')}\ntheme = "${theme}"\n`;
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      const tmp = `${configPath}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, next, 'utf8');
      fs.renameSync(tmp, configPath);
      return true;
    } catch (err) {
      logger.warn({ err, configPath }, '写入 Waylyrics 配置失败');
      return false;
    }
  }

  async startService(): Promise<{ ok: boolean; message?: string }> {
    if (await this.dbus.probe()) return { ok: true, message: 'waylyrics 已在运行' };
    try {
      await execFileText('systemctl', ['--user', 'start', SERVICE_NAME]);
      return { ok: true, message: '已启动 ayaka-waylyrics.service' };
    } catch {
      const binary = waylyricsBinaryPath(this.env);
      if (!fs.existsSync(binary)) return { ok: false, message: `未找到 ${binary}` };
      try {
        const { spawn } = await import('node:child_process');
        const child = spawn(binary, [], { detached: true, stdio: 'ignore' });
        child.unref();
        return { ok: true, message: '已直接启动 waylyrics' };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }
  }

  async restartService(): Promise<{ ok: boolean; message?: string }> {
    try {
      await execFileText('systemctl', ['--user', 'restart', SERVICE_NAME]);
      return { ok: true, message: '已重启 ayaka-waylyrics.service' };
    } catch {
      // 没有安装 unit / 手动启动的 waylyrics：重启一次进程，确保新 config.toml 生效。
      try {
        await execFileText('pkill', ['-x', 'waylyrics']);
        await new Promise((resolve) => setTimeout(resolve, 350));
      } catch {
        // 没在运行也继续尝试启动
      }
      return this.startService();
    }
  }

  async stopService(): Promise<{ ok: boolean; message?: string }> {
    try {
      await execFileText('systemctl', ['--user', 'stop', SERVICE_NAME]);
      return { ok: true, message: '已停止 ayaka-waylyrics.service' };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  close(): void {
    this.dbus.close();
  }
}
