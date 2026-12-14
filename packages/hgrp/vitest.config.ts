import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';

// hgrp sits above ecs, renderer and animation, so it resolves all of their aliases (also
// declared in the root tsconfig and web-client's vite and vitest configs) and loads their
// shader / glTF imports with the shared asset loaders. Node environment: anything that needs a
// GPUDevice or the page is checked in the browser.
export default defineConfig({
  plugins: [lowerDecorators(), wgslLoader(), gltfLoader()],
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
    // Shipped as undeclared ES modules: see the animation package's config
    server: { deps: { inline: ['@noname0310/mmd-parser'] } },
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
      { find: /^@hgrp\/(.*)/, replacement: resolve(import.meta.dirname, 'src/$1') },
      { find: /^@hgrp$/, replacement: resolve(import.meta.dirname, 'src') },
      { find: /^@workers\/(.*)/, replacement: resolve(import.meta.dirname, '../workers/src/$1') },
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, '../physics/src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, '../physics/src') },
    ],
  },
});
