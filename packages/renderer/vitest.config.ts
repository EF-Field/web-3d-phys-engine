import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';

// Mirrors packages/ecs/vitest.config.ts (same shared asset loaders, same alias set — the
// aliases are also declared in the root tsconfig and web-client's vite config). Node
// environment: the renderer's testable surface is pure data/layout code; anything that needs
// a GPUDevice can only be exercised in the browser.
export default defineConfig({
  plugins: [lowerDecorators(), wgslLoader(), gltfLoader()],
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache', 'src/**/*.gpu.test.ts'],
    testTimeout: 10000,
  },
  resolve: {
    alias: [
      { find: /^@ecs\/(.*)/, replacement: resolve(import.meta.dirname, '../ecs/src/$1') },
      { find: /^@ecs$/, replacement: resolve(import.meta.dirname, '../ecs/src') },
      { find: /^@renderer\/(.*)/, replacement: resolve(import.meta.dirname, 'src/$1') },
      { find: /^@renderer$/, replacement: resolve(import.meta.dirname, 'src') },
      { find: /^@animation\/(.*)/, replacement: resolve(import.meta.dirname, '../animation/src/$1') },
      { find: /^@animation$/, replacement: resolve(import.meta.dirname, '../animation/src') },
      { find: /^@workers\/(.*)/, replacement: resolve(import.meta.dirname, '../workers/src/$1') },
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, '../physics/src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, '../physics/src') },
    ],
  },
});
