import { resolve } from 'path';
import { defineConfig } from 'vitest/config';

// The physics package imports nothing of the other packages, so it resolves only its own alias
// (also declared in the root tsconfig, web-client's vite config and the ecs / hgrp / web-client
// vitest configs). Node environment: the formulas are pure functions.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
  },
  resolve: {
    alias: [
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, 'src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, 'src') },
    ],
  },
});
