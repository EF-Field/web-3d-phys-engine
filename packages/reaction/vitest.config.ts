import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { sourceAliases } from '../../scripts/vite-sources.ts';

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
      ...sourceAliases(['reaction', 'workers', 'kernels', 'physics']),
      // Of ecs, the spatial grid alone: what `core/` may reach
      {
        find: /^@ecs\/core\/spatial\/(.*)/,
        replacement: resolve(import.meta.dirname, '../ecs/src/core/spatial/$1'),
      },
    ],
  },
});
