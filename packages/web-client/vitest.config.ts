import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins, UNDECLARED_ES_MODULES } from '../../scripts/vite-sources.ts';

// The stage modules' pure parts (data resolution, rules) are tested here; anything that needs
// the page, a GPUDevice or the asset server is checked in the browser. Same shared asset
// loaders as the renderer's config, and the aliases of this package's vite config
// (scripts/vite-sources.ts). Node environment.
export default defineConfig({
  plugins: sourcePlugins(),
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    // The asset suites run in a browser (vitest.assets.config.ts)
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache', 'src/**/*.assets.test.ts'],
    testTimeout: 10000,
    server: { deps: { inline: UNDECLARED_ES_MODULES } },
  },
  resolve: {
    alias: aliasesOf('web-client'),
  },
});
