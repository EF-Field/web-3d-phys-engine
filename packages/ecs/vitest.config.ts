import { resolve } from 'path';
import { defineConfig } from 'vitest/config';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';

export default defineConfig({
  plugins: [lowerDecorators(), wgslLoader(), gltfLoader()],
  test: {
    environment: 'jsdom',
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

    setupFiles: ['./src/test/setup.ts'],
  },

  resolve: {
    alias: [
      { find: /^@ecs\/(.*)/, replacement: resolve(import.meta.dirname, 'src/$1') },
      { find: /^@ecs$/, replacement: resolve(import.meta.dirname, 'src') },
      { find: /^@renderer\/(.*)/, replacement: resolve(import.meta.dirname, '../renderer/src/$1') },
      { find: /^@renderer$/, replacement: resolve(import.meta.dirname, '../renderer/src') },
      {
        find: /^@animation\/(.*)/,
        replacement: resolve(import.meta.dirname, '../animation/src/$1'),
      },
      { find: /^@animation$/, replacement: resolve(import.meta.dirname, '../animation/src') },
      { find: /^@factory\/(.*)/, replacement: resolve(import.meta.dirname, '../factory/src/$1') },
      { find: /^@factory$/, replacement: resolve(import.meta.dirname, '../factory/src') },
      { find: /^@workers\/(.*)/, replacement: resolve(import.meta.dirname, '../workers/src/$1') },
      { find: /^@physics\/(.*)/, replacement: resolve(import.meta.dirname, '../physics/src/$1') },
      { find: /^@physics$/, replacement: resolve(import.meta.dirname, '../physics/src') },
    ],
  },
});
