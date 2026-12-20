import { defineConfig } from 'vitest/config';
import { aliasesOf, sourcePlugins, UNDECLARED_ES_MODULES } from '../../scripts/vite-sources.ts';

export default defineConfig({
  plugins: sourcePlugins(),
  test: {
    environment: 'node',
    globals: true,

    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    // Timed suites (`*.speed.test.ts`) run alone, `test:speed`: beside the others they time the
    // machine's load
    exclude: [
      'node_modules',
      'dist',
      '.idea',
      '.git',
      '.cache',
      'src/**/*.gpu.test.ts',
      ...(process.env.ECS_SPEED ? [] : ['src/**/*.speed.test.ts']),
    ],

    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: [
        'node_modules/',
        'src/**/*.d.ts',
        'src/**/*.test.{js,ts}',
        'src/**/*.spec.{js,ts}',
        'src/**/__tests__/**',
      ],
    },

    testTimeout: 10000,
    server: { deps: { inline: UNDECLARED_ES_MODULES } },

    setupFiles: ['./src/test/setup.ts'],
  },

  resolve: {
    alias: aliasesOf('ecs'),
  },
});
