import { defineConfig } from 'vitest/config';
import { aliasesOf } from '../../scripts/vite-sources.ts';

// The animation package imports nothing of the other packages, so it resolves only its own
// alias (scripts/vite-sources.ts). Node environment: animation is pure data code.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    exclude: ['node_modules', 'dist', '.idea', '.git', '.cache'],
    testTimeout: 10000,
    // The VMD parser ships ES modules without declaring them (no "type": "module", extensionless
    // specifiers), which Node cannot load; Vite transforms it like source instead.
    server: { deps: { inline: ['@noname0310/mmd-parser'] } },
  },
  resolve: {
    alias: aliasesOf('animation'),
  },
});
