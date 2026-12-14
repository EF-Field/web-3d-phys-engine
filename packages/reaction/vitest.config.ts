import { resolve } from 'path';
import { defineConfig } from 'vitest/config';

// `core/` and `content/` import no other package but physics and ecs's spatial grid, and are
// what the tests here cover; the ECS adapter (`ecs/`) is exercised by the stage that mounts it.
// Node environment: pure data code.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache', 'src/**/*.gpu.test.ts'],
    testTimeout: 10000,
  },
  resolve: {
    alias: [
      { find: /^@reaction\/(.*)/, replacement: resolve(import.meta.dirname, 'src/$1') },
      { find: /^@reaction$/, replacement: resolve(import.meta.dirname, 'src') },
      { find: /^@workers\/(.*)/, replacement: resolve(import.meta.dirname, '../workers/src/$1') },
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, '../physics/src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, '../physics/src') },
      {
        find: /^@ecs\/core\/spatial\/(.*)/,
        replacement: resolve(import.meta.dirname, '../ecs/src/core/spatial/$1'),
      },
    ],
  },
});
