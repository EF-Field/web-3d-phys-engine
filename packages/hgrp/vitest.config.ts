import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins, UNDECLARED_ES_MODULES } from '../../scripts/vite-sources.ts';

// hgrp sits above ecs, renderer and animation, so it resolves all of their aliases
// (scripts/vite-sources.ts) and loads their
// shader / glTF imports with the shared asset loaders. Node environment: anything that needs a
// GPUDevice or the page is checked in the browser.
export default defineConfig({
  plugins: sourcePlugins(),
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
    server: { deps: { inline: UNDECLARED_ES_MODULES } },
  },
  resolve: {
    alias: aliasesOf('hgrp'),
  },
});
