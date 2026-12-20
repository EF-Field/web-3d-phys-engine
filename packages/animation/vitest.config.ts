import { defineConfig } from 'vitest/config';
import { aliasesOf, UNDECLARED_ES_MODULES } from '../../scripts/vite-sources.ts';

// The animation package imports nothing of the other packages, so it resolves only its own
// alias (scripts/vite-sources.ts). Node environment: animation is pure data code.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
    server: { deps: { inline: UNDECLARED_ES_MODULES } },
  },
  resolve: {
    alias: aliasesOf('animation'),
  },
});
