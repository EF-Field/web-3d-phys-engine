import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import {
  isWuwaAsset,
  type WuwaAssetManifest,
  type WuwaCharacterLabel,
} from './src/stages/wuwa/manifest.ts';

export const WUWA_ASSET_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'assets/wuwa',
);

function* filesBelow(folder: string): Generator<string> {
  if (!fs.existsSync(folder)) return;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const entryPath = path.join(folder, entry.name);
    if (entry.isDirectory()) yield* filesBelow(entryPath);
    else if (entry.isFile()) yield entryPath;
  }
}

/**
 * The published files of the set under assets/wuwa (manifest.ts isWuwaAsset), in path order, and
 * the roster's label of each character. Shared by the dev server's manifest and the deploy
 * tooling, which publish the same files.
 */
export function scanWuwaAssets(): { files: string[]; labels: Record<string, WuwaCharacterLabel> } {
  const files: string[] = [];
  const labels: Record<string, WuwaCharacterLabel> = {};
  for (const file of filesBelow(WUWA_ASSET_ROOT)) {
    const rel = path.relative(WUWA_ASSET_ROOT, file).split(path.sep).join('/');
    if (!isWuwaAsset(rel)) continue;
    files.push(rel);
    const preset = /^([^_/][^/]*)\/preset\.json$/.exec(rel);
    if (preset) labels[preset[1]] = labelOf(file);
  }
  files.sort();
  return { files, labels };
}

// Dev: the manifest named by VITE_WUWA_MANIFEST is generated per request from the gitignored
// asset folder, its URLs pointing at the files the dev server serves from the package root, so a
// freshly cooked character shows up on reload
export function wuwaAssetManifestDevPlugin(): Plugin {
  let manifestPath = '';
  let packageRoot = '';
  // The preview server serves the build as the dev server serves the source: both answer these
  const install = (server: ViteDevServer | PreviewServer) => {
    if (!manifestPath.startsWith('/')) return;
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== manifestPath) return next();
      const base = '/' + path.relative(packageRoot, WUWA_ASSET_ROOT).split(path.sep).join('/');
      const scan = scanWuwaAssets();
      const files = Object.fromEntries(scan.files.map((rel) => [rel, `${base}/${rel}`]));
      const manifest: WuwaAssetManifest = { files, labels: scan.labels };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(manifest));
    });
  };
  return {
    name: 'wuwa-asset-manifest-dev',
    apply: 'serve',
    configResolved(config) {
      manifestPath = config.env.VITE_WUWA_MANIFEST ?? '';
      packageRoot = config.root;
    },
    configureServer: install,
    configurePreviewServer: install,
  };
}

const labelCache = new Map<string, { mtimeMs: number; label: WuwaCharacterLabel }>();

// A preset is read again only once it was cooked again
function labelOf(presetFile: string): WuwaCharacterLabel {
  const { mtimeMs } = fs.statSync(presetFile);
  const cached = labelCache.get(presetFile);
  if (cached?.mtimeMs === mtimeMs) return cached.label;
  const { displayName, skin, portraits } = JSON.parse(
    fs.readFileSync(presetFile, 'utf8'),
  ) as WuwaCharacterLabel;
  const label = { displayName, skin, portraits };
  labelCache.set(presetFile, { mtimeMs, label });
  return label;
}
