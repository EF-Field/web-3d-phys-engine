import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { execSync } from 'child_process';
import fs from 'fs-extra';
import { resolve } from 'path';
import { defineConfig } from 'vite';
import { gltfLoader, wgslLoader } from '../../scripts/vite-asset-loaders.ts';
import { lowerDecorators } from '../../scripts/vite-decorators.ts';
import { hgrpAssetManifestDevPlugin } from './hgrpAssets.ts';
import { polyHavenAssetsDevPlugin } from './polyHavenAssets.ts';

const packageJson = fs.readJSONSync(resolve(import.meta.dirname, '../../package.json'));

// Builds drop the diagnostic logging; warnings and errors stay, the one trace a deployed page
// leaves when something fails
const dropDiagnosticLogs = {
  manualPureFunctions: [
    'console.log',
    'console.info',
    'console.debug',
    'console.trace',
    'console.table',
  ],
};

const REACT_VENDOR =
  /[\\/]node_modules[\\/](react|react-dom|scheduler|@radix-ui|@floating-ui|cmdk|lucide-react|use-sync-external-store|react-remove-scroll[^\\/]*|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce|detect-node-es|tslib|classnames|radix-ui)[\\/]/;

// The published page's own code in chunks by how often they change: `core` (the engine
// packages, the stage and the workbench's store, which change with almost every deployment),
// `ui` (the workbench's React components and styles) and the entity tab, each lazy-loaded where
// it is used. Imports run one way only — ui → core, entity tab → core, never core → either —
// so no chunk names another that names it back: a pair that does takes its file-name hashes
// from each other and comes out of two builds of the same code under different names.
// `core` imports no React either (the stores' React hooks live in `ui`'s components/): one
// import of it there makes `core` import `react-vendor`, and the whole React stack, its CSS
// included, loads with the engine instead of with the lazy UI.
const HGRP_UI =
  /[\\/]web-client[\\/]src[\\/]ui[\\/]hgrp[\\/](components[\\/]|styles[\\/]|mount\.tsx)/;
const HGRP_ENTITY_TAB = /[\\/]web-client[\\/]src[\\/]ui[\\/](entityTab\.ts|inspector[\\/])/;
const HGRP_CORE = /[\\/]packages[\\/](ecs|renderer|animation|factory|physics|reaction|hgrp|web-client)[\\/]src[\\/]/;
const HGRP_ENTRY = /[\\/]web-client[\\/]src[\\/]hgrp\.ts$/;
function hgrpChunk(id: string): string | undefined {
  if (HGRP_UI.test(id)) return 'ui';
  if (HGRP_ENTITY_TAB.test(id)) return 'entity-tab';
  if (HGRP_CORE.test(id) && !HGRP_ENTRY.test(id)) return 'core';
  return undefined;
}

// `tailscale cert --cert-file .certs/dev.crt --key-file .certs/dev.key <machine>.<tailnet>.ts.net`
// issues a publicly trusted certificate, so every tailnet device accepts https://<that name>:5173
// DEV_HTTP=1 serves plain http instead, a secure context on localhost only: for a browser
// that cannot take the tailnet name, such as an embedded one
const plainHttp = process.env.DEV_HTTP === '1';
const devCert =
  !plainHttp &&
  fs.existsSync(resolve(import.meta.dirname, '.certs/dev.crt')) &&
  fs.existsSync(resolve(import.meta.dirname, '.certs/dev.key'))
    ? {
        cert: fs.readFileSync(resolve(import.meta.dirname, '.certs/dev.crt')),
        key: fs.readFileSync(resolve(import.meta.dirname, '.certs/dev.key')),
      }
    : undefined;

export default defineConfig(({ mode, command }) => {
  return {
    base: '/',
    // Dev server only: SharedArrayBuffer needs a secure context, and plain http is one only on
    // localhost. Chrome withholds cross-origin isolation from a page whose certificate was
    // clicked through, so the cert must be trusted: a `tailscale cert` pair in .certs/ (see
    // below), else a self-signed one that only works on localhost-class origins
    plugins: [
      react(),
      lowerDecorators(),
      wgslLoader(),
      gltfLoader(),
      hgrpAssetManifestDevPlugin(),
      polyHavenAssetsDevPlugin(),
      ...(command === 'build' && mode === 'hgrp'
        ? [
            {
              name: 'hgrp-default-index',
              closeBundle() {
                const distDir = resolve(import.meta.dirname, './dist');
                const hgrpHtml = resolve(distDir, 'hgrp.html');
                const indexHtml = resolve(distDir, 'index.html');
                if (fs.existsSync(hgrpHtml)) {
                  fs.copyFileSync(hgrpHtml, indexHtml);
                }
              },
            },
          ]
        : []),
      ...(command === 'serve' && !devCert && !plainHttp ? [basicSsl()] : []),
    ],
    worker: {
      // Module workers: the asset worker imports WebAssembly as an ES module (mikktspace), whose
      // instantiation is a top-level await that a classic (iife) worker cannot hold
      format: 'es',
      plugins: () => [lowerDecorators(), wgslLoader(), gltfLoader()],
      rolldownOptions: { treeshake: dropDiagnosticLogs },
    },
    publicDir: 'public',
    build: {
      outDir: resolve(import.meta.dirname, './dist'),
      emptyOutDir: true,
      assetsDir: 'assets',
      rolldownOptions: {
        treeshake: dropDiagnosticLogs,
        // `--mode hgrp` builds the HGRP-only page alone (the published site); every other
        // build is the development entry with all stages
        input: resolve(import.meta.dirname, mode === 'hgrp' ? 'hgrp.html' : 'index.html'),
        output: {
          keepNames: true,
          // The React UI stack changes only with a dependency bump, so it gets a chunk of its
          // own and a deployment that touches the app leaves its cached copy valid. Only
          // third-party code goes here: it never imports the app, so the split cannot form a
          // chunk cycle (the reason ecs and renderer stay unsplit).
          codeSplitting: {
            groups: [
              {
                debugName: 'app-chunks',
                name(id) {
                  if (REACT_VENDOR.test(id)) return 'react-vendor';
                  return (mode === 'hgrp' && hgrpChunk(id)) || null;
                },
              },
            ],
          },
        },
      },
    },
    resolve: {
      alias: {
        '@ecs': resolve(import.meta.dirname, '../ecs/src'),
        '@ecs/core': resolve(import.meta.dirname, '../ecs/src/core'),
        '@ecs/components': resolve(import.meta.dirname, '../ecs/src/components'),
        '@ecs/systems': resolve(import.meta.dirname, '../ecs/src/systems'),
        '@ecs/entities': resolve(import.meta.dirname, '../ecs/src/entities'),
        '@ecs/constants': resolve(import.meta.dirname, '../ecs/src/constants'),
        '@ecs/types': resolve(import.meta.dirname, '../ecs/src/types'),
        '@renderer': resolve(import.meta.dirname, '../renderer/src'),
        '@renderer/*': resolve(import.meta.dirname, '../renderer/src'),
        '@animation': resolve(import.meta.dirname, '../animation/src'),
        '@factory': resolve(import.meta.dirname, '../factory/src'),
        '@workers': resolve(import.meta.dirname, '../workers/src'),
        '@physics': resolve(import.meta.dirname, '../physics/src'),
        '@reaction': resolve(import.meta.dirname, '../reaction/src'),
        '@hgrp': resolve(import.meta.dirname, '../hgrp/src'),
      },
    },
    optimizeDeps: {
      include: ['@gltf-transform/core', '@gltf-transform/extensions'],
    },
    json: {
      stringify: true,
    },
    server: {
      port: 5173,
      host: '0.0.0.0',
      https: devCert,
      allowedHosts: ['.ts.net'],
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Opener-Policy': 'same-origin',
      },
      // Static runtime assets are served on demand and rescanned per manifest request;
      // watching them with chokidar stalls Vite's event loop on Windows.
      watch: {
        ignored: ['**/assets/hgrp/**', '**/assets/polyhaven/**'],
      },
    },
    define: {
      // When the page was built, shown as the site's last update (About). The commit's date, not
      // the clock's: a value that differs between two builds of the same code renames every
      // chunk that reads it
      'import.meta.env.VITE_BUILD_TIME': JSON.stringify((() => {
        try {
          return execSync('git log -1 --format=%cI', { encoding: 'utf8' }).trim();
        } catch {
          return new Date().toISOString();
        }
      })()),
      'import.meta.env.VITE_REPO_URL': JSON.stringify(
        packageJson.repository?.url?.replace('.git', ''),
      ),
    },
  };
});
