import fs from 'node:fs';
import path from 'node:path';
import {
  ConfigFileError,
  DEFAULT_CONFIG_PATH,
  REPO_ROOT,
  type LoadConfigOptions,
  type LoadedConfig,
} from './loader.js';
import { ConfigValidationError, SettingsCatalogError } from './catalog.js';
import { ConfigStore, configStore, getConfig, type SecretMeta } from './store.js';
import type { AyakaConfig } from './resolve.js';

export { ConfigStore, configStore, getConfig };
export { ConfigFileError, DEFAULT_CONFIG_PATH, REPO_ROOT };
export { LOOPBACK_HOSTS, isLoopbackHost } from './schema.js';
export { ConfigValidationError, SettingsCatalogError };
export { SETTING_DEFS, SETTING_GROUPS, SETTING_TEST_SERVICES, getSettingDef } from './catalog.js';
export type { SecretMeta };
export type {
  ParsedSetting,
  SettingControl,
  SettingDef,
  SettingGroupInfo,
  SettingKind,
  SettingOption,
  SettingPreset,
  SettingSectionInfo,
  SettingTestService,
} from './catalog.js';
export type { AyakaConfig };
export type { LoadConfigOptions, LoadedConfig };
export type {
  JudgeMode,
  DesktopLyricsMode,
  AlignModel,
  AlignDevice,
  LyricsIdentityMode,
  WebFetchProviderId,
} from './resolve.js';

/** 启动/测试用：显式加载配置文件（不传路径则读 AYAKA_CONFIG / <repo>/config/ayaka.yaml）。 */
export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  return configStore.load(options);
}

export function ensureDirs(): void {
  const cfg = getConfig();
  fs.mkdirSync(cfg.app.dataDir, { recursive: true });
  fs.mkdirSync(cfg.downloads.dir, { recursive: true });
  fs.mkdirSync(cfg.plugins.dir, { recursive: true });
  fs.mkdirSync(path.join(cfg.app.configDir, 'skills'), { recursive: true });
  fs.mkdirSync(path.join(cfg.app.configDir, 'taste'), { recursive: true });
}

export function getDbPath(): string {
  return getConfig().paths.dbPath;
}

export function getMpvSocketPath(): string {
  return getConfig().playback.mpvSocket;
}
