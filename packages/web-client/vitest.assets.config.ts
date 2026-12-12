import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { hgrpAssetManifestDevPlugin } from './hgrpAssets.ts';
import base from './vitest.config.ts';

// The asset set's own suites (`*.assets.test.ts`, `pnpm test:assets`): the HGRP stage booted in
// Chromium against the machine-local converted set (assets/hgrp, served through the dev manifest
// like `pnpm dev`), skipped without one. On the machine's own GPU, unlike the compute suites
// (scripts/vitest-gpu.ts): the software adapter loses its device compiling the character
// shaders. Cross-origin isolated like the dev server: the prop simulation shares its output in a
// SharedArrayBuffer.
export default defineConfig({
  plugins: [...(base.plugins ?? []), hgrpAssetManifestDevPlugin()],
  resolve: base.resolve,
  define: {
    'import.meta.env.HGRP_CHARACTERS': JSON.stringify(process.env.HGRP_CHARACTERS ?? ''),
  },
  // Everything the stage pulls in pre-bundled up front: a dependency discovered mid-run makes
  // Vite reload the page, which loses the device the run is on. The asset worker is reached only
  // through a `?worker` import the scan does not follow.
  optimizeDeps: {
    entries: ['src/**/*.assets.test.ts', '../renderer/src/assets/worker/*.ts'],
    include: ['@swc/helpers/_/_apply_decs_2311', '@swc/helpers/_/_identity', 'gl-matrix'],
  },
  server: {
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  },
  test: {
    globals: true,
    include: ['src/**/*.assets.test.ts'],
    // Every character loads, compiles its pipelines and unloads in one test
    testTimeout: 30 * 60_000,
    hookTimeout: 5 * 60_000,
    browser: {
      enabled: true,
      headless: true,
      viewport: { width: 1280, height: 720 },
      provider: playwright({
        launchOptions: {
          ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
          args: [
            '--enable-unsafe-webgpu',
            '--enable-gpu',
            process.platform === 'win32' ? '--use-angle=d3d11' : '--use-angle=metal',
            '--ignore-gpu-blocklist',
          ],
        },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
