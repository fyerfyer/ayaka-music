import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LyricsAlignService } from './service.js';
import type { AlignWorkerManager } from './whisper.js';

function serviceWith(manager: unknown): LyricsAlignService<unknown> {
  return new LyricsAlignService<unknown>({
    library: {} as never,
    getLyrics: async () => null,
    manager: {},
    alignManager: manager as AlignWorkerManager,
    buildView: () => null,
    emitView: () => undefined,
  });
}

test('alignStatus：只读状态，不调用 get/ensureStarted', () => {
  let getCalls = 0;
  const service = serviceWith({
    status: () => null,
    get: async () => {
      getCalls += 1;
      throw new Error('should not start worker');
    },
    close: async () => undefined,
  });
  const status = service.alignStatus();
  assert.equal(getCalls, 0);
  assert.equal(status.running, false);
  assert.equal(status.available, status.enabled ? null : false);
});

test('probeAlignStatus：显式探测才启动 worker', async () => {
  let getCalls = 0;
  const service = serviceWith({
    status: () => null,
    get: async () => {
      getCalls += 1;
      return {
        ensureStarted: async () => ({
          type: 'hello',
          version: 1,
          model: 'medium',
          device: 'cpu',
          computeType: 'int8',
          cudaError: null,
          separateAvailable: false,
          cacheDir: '/tmp',
        }),
      };
    },
    close: async () => undefined,
  });
  const status = await service.probeAlignStatus();
  assert.equal(getCalls, 1);
  assert.equal(status.available, true);
  assert.equal(status.device, 'cpu');
});
