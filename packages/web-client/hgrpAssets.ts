import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import {
  HGRP_CLIP_INDEX,
  hgrpAssetKind,
  type HGRPAssetManifest,
  type HGRPClipIndex,
} from '../hgrp/src/assets/manifest.ts';

export const HGRP_ASSET_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'assets/hgrp',
);

export interface HGRPAssetScan {
  // Published asset paths under the root, posix-separated, sorted
  files: string[];
  clipIndexes: Record<string, HGRPClipIndex>;
}

// A cook rewrites the folder while the dev server reads it: a file listed may be gone
function unlessGone<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// Every file below a folder. Folder by folder: Node's recursive listing throws when one goes while
// it is under way
function* filesBelow(folder: string): Generator<string> {
  for (const entry of unlessGone(() => fs.readdirSync(folder, { withFileTypes: true })) ?? []) {
    const entryPath = path.join(folder, entry.name);
    if (entry.isDirectory()) yield* filesBelow(entryPath);
    else if (entry.isFile()) yield entryPath;
  }
}

export function scanHGRPAssets(root: string = HGRP_ASSET_ROOT): HGRPAssetScan {
  const files: string[] = [];
  const clipIndexes: Record<string, HGRPClipIndex> = {};
  for (const file of filesBelow(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (HGRP_CLIP_INDEX.test(rel)) {
      const index = unlessGone(() => fs.readFileSync(file, 'utf8'));
      if (index) clipIndexes[rel.replace(/\/clips\/index\.json$/, '')] = JSON.parse(index);
    } else if (hgrpAssetKind(rel)) {
      files.push(rel);
    }
  }
  files.sort();
  return { files, clipIndexes };
}

// A file's content hash, kept while its size and modification time stay the same
interface ContentHash {
  size: number;
  mtimeMs: number;
  hash: string;
}

/**
 * The files still there, by path, each with its size and its canonical path: the first (sorted) of
 * the files with the same bytes. Folders hold copies of one texture (an effect drawing a
 * character's weapon, a character's outfits), and the engine keeps one copy of a file per URL, as
 * a deployment's content-hashed names give it. Only files whose size another file shares are hashed.
 */
function canonicalFiles(
  root: string,
  files: readonly string[],
  hashes: Map<string, ContentHash>,
): Map<string, { path: string; size: number }> {
  const bySize = new Map<number, string[]>();
  const stats = new Map<string, fs.Stats>();
  for (const file of files) {
    const stat = unlessGone(() => fs.statSync(path.join(root, file)));
    if (!stat) continue;
    stats.set(file, stat);
    const same = bySize.get(stat.size) ?? [];
    same.push(file);
    bySize.set(stat.size, same);
  }
  const there = new Map([...stats].map(([file, { size }]) => [file, { path: file, size }]));
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    const firstByHash = new Map<string, string>();
    for (const file of same) {
      const stat = stats.get(file)!;
      let entry = hashes.get(file);
      if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
        const bytes = unlessGone(() => fs.readFileSync(path.join(root, file)));
        if (!bytes) {
          there.delete(file);
          continue;
        }
        const hash = createHash('sha256').update(bytes).digest('hex');
        entry = { size: stat.size, mtimeMs: stat.mtimeMs, hash };
        hashes.set(file, entry);
      }
      const first = firstByHash.get(entry.hash);
      if (first) there.get(file)!.path = first;
      else firstByHash.set(entry.hash, file);
    }
  }
  return there;
}

// Dev: the manifest named by VITE_HGRP_MANIFEST is generated per request from the asset folder,
// and its URLs point at the files themselves, which the dev server serves from the package
// root — so a freshly converted character shows up on reload with no build step. Copies of one
// file share one URL (canonicalFiles).
export function hgrpAssetManifestDevPlugin(): Plugin {
  let manifestPath = '';
  let packageRoot = '';
  const hashes = new Map<string, ContentHash>();
  // The preview server serves the build as the dev server serves the source: both answer these
  const install = (server: ViteDevServer | PreviewServer) => {
    if (!manifestPath.startsWith('/')) return;
    server.middlewares.use((req, res, next) => {
      if (req.url?.split('?')[0] !== manifestPath) return next();
      const { files, clipIndexes } = scanHGRPAssets();
      const base = '/' + path.relative(packageRoot, HGRP_ASSET_ROOT).split(path.sep).join('/');
      const there = [...canonicalFiles(HGRP_ASSET_ROOT, files, hashes)];
      const manifest: HGRPAssetManifest = {
        files: Object.fromEntries(
          there.map(([file, canonical]) => [file, `${base}/${canonical.path}`]),
        ),
        bytes: there.map(([, { size }]) => size),
        clipIndexes,
      };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(manifest));
    });
  };
  return {
    name: 'hgrp-asset-manifest-dev',
    apply: 'serve',
    configResolved(config) {
      manifestPath = config.env.VITE_HGRP_MANIFEST ?? '';
      packageRoot = config.root;
    },
    configureServer: install,
    configurePreviewServer: install,
  };
}
