import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins } from '../../scripts/vite-sources.ts';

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
    // Shipped as undeclared ES modules: see the animation package's config
    server: { deps: { inline: ['@noname0310/mmd-parser'] } },
  },
  resolve: {
    alias: aliasesOf('hgrp'),
  },
});
