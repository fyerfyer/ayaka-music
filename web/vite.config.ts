import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 稳定 vendor 分组：业务路由 chunk 变化不影响这些缓存键；未列出的依赖交给 Rollup 自动拆分。 */
function vendorChunk(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  const pkg = id.split('node_modules/').pop() ?? id;
  if (
    pkg.startsWith('react/') ||
    pkg.startsWith('react-dom/') ||
    pkg.startsWith('react-router') ||
    pkg.startsWith('scheduler/') ||
    pkg.startsWith('use-sync-external-store/')
  ) {
    return 'vendor-react';
  }
  if (pkg.startsWith('@mantine/') || pkg.startsWith('@tabler/')) return 'vendor-mantine';
  if (pkg.startsWith('@tanstack/')) return 'vendor-tanstack';
  // 入口与 Agent 共用 zustand；单独成 chunk，避免把整个 agent vendor 拖进首屏。
  if (pkg.startsWith('zustand/')) return 'vendor-state';
  if (pkg.startsWith('@assistant-ui/') || pkg.startsWith('assistant-stream/')) {
    return 'vendor-assistant';
  }
  if (pkg.startsWith('@ai-sdk/') || pkg.startsWith('ai/') || pkg.startsWith('zod/')) {
    return 'vendor-ai';
  }
  return undefined;
}

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // 开发/构建直接吃 SDK 源码，避免依赖预构建产物（与 server tsconfig paths 同理）
      '@ayaka-music-pipe/plugin-sdk': path.resolve(__dirname, '../packages/plugin-sdk/src/index.ts'),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8741',
      '/ws': { target: 'ws://127.0.0.1:8741', ws: true },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: vendorChunk,
      },
    },
  },
});
