import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { execSync } from 'child_process';
import fs from 'fs-extra';
import { resolve } from 'path';
import { defineConfig } from 'vite';
import { aliasesOf, sourcePlugins } from '../../scripts/vite-sources.ts';
import { firstScreenPlugins } from './firstScreen.ts';
import { hgrpAssetManifestDevPlugin } from './hgrpAssets.ts';
import { looseAssetsPreviewPlugin } from './looseAssets.ts';
import { polyHavenAssetsDevPlugin } from './polyHavenAssets.ts';
import { wuwaAssetManifestDevPlugin } from './wuwaAssets.ts';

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

// The third-party code the page starts with. It changes with a dependency bump only, and a
// package left out of the list stays with whoever imports it: those loaded on demand (rapier,
// meshoptimizer, zstddec, the MMD parser) are chunks of their own by their dynamic
// import. Of zustand the framework-free store alone: its React half belongs to the lazy UI.
const VENDOR =
  /[\\/]node_modules[\\/](gl-matrix|chroma-js|primitive-geometry|pure-rand|simplex-noise|comlink|fast-png|iobuffer|@swc[\\/]helpers)[\\/]|[\\/]zustand[\\/]esm[\\/]vanilla\.mjs$|vite[\\/]preload-helper/;

// What an `import()` loads is a chunk as it is, its file named after the module. One whose name
// says nothing is renamed here: a group of it instead would add a file that only re-exports it.
const LAZY_CHUNK_NAMES: Record<string, string> = { mount: 'ui', dist: 'mmd-parser' };

interface ChunkGroup {
  name: string;
  test: RegExp | ((id: string) => boolean);
}

const VENDOR_CHUNKS: ChunkGroup[] = [
  { name: 'react-vendor', test: REACT_VENDOR },
  { name: 'vendor', test: VENDOR },
];

// A group takes the modules it matches and everything they import that no group before it took,
// so the groups are listed from the bottom layer up
const layered = (groups: ChunkGroup[]) =>
  groups.map((group, i) => ({ ...group, priority: groups.length - i }));

// The published page's own code in chunks by what they are built on, so a deployment renames
// only the chunks at and above what it touched:
//
//   engine  ←  content  ←  app  ←  ui (lazy)
//
// The shaders stay with the code that uses them: a chunk of nothing but WGSL would hand them out.
// Imports run one way only, as the packages' layering has it. A chunk names the ones it imports
// by their hashed file names, so a pair that named each other would take its hashes from each
// other and come out of two builds of the same code under different names. ecs and renderer do
// import each other, which is why the engine is one chunk.
// `app` imports no React either (components and the stores' React hooks are `ui`'s): one
// import of it there makes `app` import `react-vendor`, and the whole React stack, its CSS
// included, loads with the engine instead of with the lazy UI.
const UI =
  /[\\/]web-client[\\/]src[\\/]ui[\\/](.*\.tsx$|hgrp[\\/](components|styles)[\\/]|useFrameTick\.ts$)/;
// The KTX2 transcoder's script as text, loaded with the first KTX2 file
const BASIS = /[\\/]assets[\\/]ktx2[\\/]basis(Assets\.ts|[\\/])/;
const ENGINE =
  /[\\/]packages[\\/](ecs|renderer|animation|factory|kernels|physics|workers)[\\/]src[\\/]/;
const APP = /[\\/]packages[\\/]web-client[\\/]src[\\/]/;
const HGRP_CHUNKS: ChunkGroup[] = [
  { name: 'engine', test: (id) => ENGINE.test(id) && !BASIS.test(id) },
  { name: 'content', test: /[\\/]packages[\\/](hgrp|reaction)[\\/]src[\\/]/ },
  { name: 'app', test: (id) => APP.test(id) && !UI.test(id) },
];
// The wuwa page's layers: the same, its content the wuwa package and the HGRP reader it shares
const WUWA_CHUNKS: ChunkGroup[] = [
  { name: 'engine', test: (id) => ENGINE.test(id) && !BASIS.test(id) },
  { name: 'content', test: /[\\/]packages[\\/](wuwa|hgrp)[\\/]src[\\/]/ },
  { name: 'app', test: (id) => APP.test(id) && !UI.test(id) },
];
// The published pages, by build mode (`--mode hgrp`, `--mode wuwa`): each its own entry alone
const PAGES: Record<string, { entry: string; chunks: ChunkGroup[] }> = {
  hgrp: { entry: 'hgrp.html', chunks: HGRP_CHUNKS },
  wuwa: { entry: 'wuwa.html', chunks: WUWA_CHUNKS },
};

// `tailscale cert --cert-file .certs/dev.crt --key-file .certs/dev.key <machine>.<tailnet>.ts.net`
// issues a publicly trusted certificate, so every tailnet device accepts https://<that name>:5173
// The dev server speaks plain http, a secure context on localhost only; DEV_HTTPS=1
// (`pnpm dev:https`, `pnpm preview:https`) serves https for other devices: with that pair when it is there, else with a
// self-signed certificate
function devCertificate() {
  const cert = resolve(import.meta.dirname, '.certs/dev.crt');
  const key = resolve(import.meta.dirname, '.certs/dev.key');
  return fs.existsSync(cert) && fs.existsSync(key)
    ? { cert: fs.readFileSync(cert), key: fs.readFileSync(key) }
    : undefined;
}

export default defineConfig(({ mode, command }) => {
  const https = command === 'serve' && process.env.DEV_HTTPS === '1';
  const devCert = https ? devCertificate() : undefined;
  const serving = {
    host: '0.0.0.0',
    https: devCert,
    allowedHosts: ['.ts.net'],
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
  };
  return {
    base: '/',
    // Dev server only: SharedArrayBuffer needs a secure context, and plain http is one only on
    // localhost. Chrome withholds cross-origin isolation from a page whose certificate was
    // clicked through, so with DEV_HTTPS=1 the cert must be trusted: a `tailscale cert` pair in
    // .certs/ (see above), else a self-signed one that only works on localhost-class origins
    plugins: [
      react(),
      ...sourcePlugins(),
      ...firstScreenPlugins(),
      hgrpAssetManifestDevPlugin(),
      polyHavenAssetsDevPlugin(),
      wuwaAssetManifestDevPlugin(),
      looseAssetsPreviewPlugin(),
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
      ...(https && !devCert ? [basicSsl()] : []),
    ],
    worker: {
      // Module workers: the asset worker imports WebAssembly as an ES module (mikktspace), whose
      // instantiation is a top-level await that a classic (iife) worker cannot hold
      format: 'es',
      plugins: () => sourcePlugins(),
      rolldownOptions: {
        treeshake: dropDiagnosticLogs,
        // What several of the services use, in one chunk: left to itself the bundler makes a
        // small one for each combination and names it after a module in it
        output: {
          codeSplitting: {
            groups: [{ name: 'shared', minShareCount: 2 }],
          },
        },
      },
    },
    publicDir: 'public',
    build: {
      outDir: resolve(import.meta.dirname, './dist'),
      emptyOutDir: true,
      assetsDir: 'assets',
      rolldownOptions: {
        treeshake: dropDiagnosticLogs,
        // `--mode hgrp` / `--mode wuwa` builds that published page alone; every other build is
        // the development entry with all stages
        input: resolve(import.meta.dirname, PAGES[mode]?.entry ?? 'index.html'),
        output: {
          keepNames: true,
          chunkFileNames: ({ name }) => `assets/${LAZY_CHUNK_NAMES[name] ?? name}-[hash].js`,
          // Third-party code changes only with a dependency bump, so it gets chunks of its own
          // and a deployment that touches the app leaves their cached copies valid. It never
          // imports the app, so the split cannot form a chunk cycle (the reason ecs and renderer
          // stay unsplit).
          codeSplitting: {
            groups: layered([...VENDOR_CHUNKS, ...(PAGES[mode]?.chunks ?? [])]),
          },
        },
      },
    },
    resolve: { alias: aliasesOf('web-client') },
    optimizeDeps: {
      include: ['@gltf-transform/core', '@gltf-transform/extensions'],
    },
    json: {
      stringify: true,
    },
    server: { port: 5173, ...serving },
    // The build served as a deployment serves it (`pnpm preview`, `pnpm preview:https`), reading
    // the loose asset sets as the dev server does: what a phone is tested on, where the dev
    // server's unbundled modules are too many requests to load
    preview: { port: 4173, ...serving },
    define: {
      // When the page was built, shown as the site's last update (About). The commit's date, not
      // the clock's: a value that differs between two builds of the same code renames every
      // chunk that reads it
      'import.meta.env.VITE_BUILD_TIME': JSON.stringify(
        execSync('git log -1 --format=%cI', { encoding: 'utf8' }).trim(),
      ),
      'import.meta.env.VITE_REPO_URL': JSON.stringify(
        packageJson.repository?.url?.replace('.git', ''),
      ),
    },
  };
});
