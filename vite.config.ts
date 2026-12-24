import { defineConfig, type Plugin } from 'vite';
// @ts-ignore -- zero-dependency ESM middleware module
import { createScoreApiHandler } from './server/scoreApi.mjs';

export function arcadeScoreServerPlugin(dataDir?: string): Plugin {
  const handler = createScoreApiHandler({
    ...(dataDir ? { dataDir } : {}),
    requireSession: true,
    minSessionElapsedMs: 1_500,
  });
  return {
    name: 'arcade-score-server',
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig({
  base: '/',
  appType: 'spa',
  cacheDir: process.env.VITE_CACHE_DIR || undefined,
  server: {
    host: '100.105.199.120',
  },
  preview: {
    host: '100.105.199.120',
  },
  plugins: [arcadeScoreServerPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@dimforge/rapier2d-compat')) {
            return 'rapier';
          }
          if (id.includes('node_modules/three')) {
            return 'three';
          }
          return undefined;
        },
      },
    },
  },
});
