import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins } from '../../scripts/vite-sources.ts';

// Mirrors packages/ecs/vitest.config.ts (same shared asset loaders; the aliases of what the
// renderer's source reaches, scripts/vite-sources.ts). Node
// environment: the renderer's testable surface is pure data/layout code; anything that needs
// a GPUDevice can only be exercised in the browser.
export default defineConfig({
  plugins: sourcePlugins(),
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache', 'src/**/*.gpu.test.ts'],
    testTimeout: 10000,
  },
  resolve: {
    alias: aliasesOf('renderer'),
  },
});
