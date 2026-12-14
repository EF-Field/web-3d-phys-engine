import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';

// The stage modules' pure parts (data resolution, rules) are tested here; anything that needs
// the page, a GPUDevice or the asset server is checked in the browser. Same shared asset
// loaders and alias set as the renderer's config (the aliases are also declared in the root
// tsconfig and this package's vite config). Node environment.
export default defineConfig({
  plugins: [lowerDecorators(), wgslLoader(), gltfLoader()],
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    // The asset suites run in a browser (vitest.assets.config.ts)
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache', 'src/**/*.assets.test.ts'],
    testTimeout: 10000,
  },
  resolve: {
    alias: [
      { find: /^@ecs\/(.*)/, replacement: resolve(import.meta.dirname, '../ecs/src/$1') },
      { find: /^@ecs$/, replacement: resolve(import.meta.dirname, '../ecs/src') },
      { find: /^@renderer\/(.*)/, replacement: resolve(import.meta.dirname, '../renderer/src/$1') },
      { find: /^@renderer$/, replacement: resolve(import.meta.dirname, '../renderer/src') },
      {
        find: /^@animation\/(.*)/,
        replacement: resolve(import.meta.dirname, '../animation/src/$1'),
      },
      { find: /^@animation$/, replacement: resolve(import.meta.dirname, '../animation/src') },
      { find: /^@factory\/(.*)/, replacement: resolve(import.meta.dirname, '../factory/src/$1') },
      { find: /^@factory$/, replacement: resolve(import.meta.dirname, '../factory/src') },
      { find: /^@reaction\/(.*)/, replacement: resolve(import.meta.dirname, '../reaction/src/$1') },
      { find: /^@reaction$/, replacement: resolve(import.meta.dirname, '../reaction/src') },
      { find: /^@hgrp\/(.*)/, replacement: resolve(import.meta.dirname, '../hgrp/src/$1') },
      { find: /^@hgrp$/, replacement: resolve(import.meta.dirname, '../hgrp/src') },
      { find: /^@workers\/(.*)/, replacement: resolve(import.meta.dirname, '../workers/src/$1') },
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, '../physics/src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, '../physics/src') },
    ],
  },
});
