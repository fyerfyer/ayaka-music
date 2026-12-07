import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { LyricService } from '../lyrics/service.js';
import type { TaskQueueRegistry } from '../tasks/index.js';
import { Downloader } from './index.js';

test('Downloader.cancel：中止已注册的直链/后处理 AbortController', () => {
  const downloader = new Downloader(
    {} as Library,
    {} as PluginManager,
    {} as LyricService,
    {} as TaskQueueRegistry,
  );
  const controller = new AbortController();
  (downloader as unknown as { aborts: Map<string, AbortController> }).aborts.set(
    'task-1',
    controller,
  );
  assert.equal(downloader.cancel('task-1'), true);
  assert.equal(controller.signal.aborted, true);
});
