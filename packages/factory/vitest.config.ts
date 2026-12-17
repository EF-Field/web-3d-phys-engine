import { defineConfig } from 'vitest/config';
import { aliasesOf } from '../../scripts/vite-sources.ts';

// The factory package imports nothing of the other packages, so it resolves only its own alias
// (scripts/vite-sources.ts). Node environment: the simulation is pure data code.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
  },
  resolve: {
    alias: aliasesOf('factory'),
  },
});
