import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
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

export function scanHGRPAssets(root: string = HGRP_ASSET_ROOT): HGRPAssetScan {
  const files: string[] = [];
  const clipIndexes: Record<string, HGRPClipIndex> = {};
  if (!fs.existsSync(root)) return { files, clipIndexes };
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const rel = path
      .relative(root, path.join(entry.parentPath, entry.name))
      .split(path.sep)
      .join('/');
    if (HGRP_CLIP_INDEX.test(rel)) {
      clipIndexes[rel.replace(/\/clips\/index\.json$/, '')] = JSON.parse(
        fs.readFileSync(path.join(root, rel), 'utf8'),
      );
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
 * Each file's canonical path: the first (sorted) of the files with the same bytes. Folders hold
 * copies of one texture (an effect drawing a character's weapon, a character's outfits), and the
 * engine keeps one copy of a file per URL, as a deployment's content-hashed names give it. Only
 * files whose size another file shares are hashed.
 */
function canonicalPaths(
  root: string,
  files: readonly string[],
  hashes: Map<string, ContentHash>,
): Map<string, string> {
  const bySize = new Map<number, string[]>();
  const stats = new Map<string, fs.Stats>();
  for (const file of files) {
    const stat = fs.statSync(path.join(root, file));
    stats.set(file, stat);
    const same = bySize.get(stat.size) ?? [];
    same.push(file);
    bySize.set(stat.size, same);
  }
  const canonical = new Map<string, string>();
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    const firstByHash = new Map<string, string>();
    for (const file of same) {
      const stat = stats.get(file)!;
      let entry = hashes.get(file);
      if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
        const hash = createHash('sha256')
          .update(fs.readFileSync(path.join(root, file)))
          .digest('hex');
        entry = { size: stat.size, mtimeMs: stat.mtimeMs, hash };
        hashes.set(file, entry);
      }
      const first = firstByHash.get(entry.hash);
      if (first) canonical.set(file, first);
      else firstByHash.set(entry.hash, file);
    }
  }
  return canonical;
}

// Dev: the manifest named by VITE_HGRP_MANIFEST is generated per request from the asset folder,
// and its URLs point at the files themselves, which the dev server serves from the package
// root — so a freshly converted character shows up on reload with no build step. Copies of one
// file share one URL (canonicalPaths).
export function hgrpAssetManifestDevPlugin(): Plugin {
  let manifestPath = '';
  let packageRoot = '';
  const hashes = new Map<string, ContentHash>();
  return {
    name: 'hgrp-asset-manifest-dev',
    apply: 'serve',
    configResolved(config) {
      manifestPath = config.env.VITE_HGRP_MANIFEST ?? '';
      packageRoot = config.root;
    },
    configureServer(server) {
      if (!manifestPath.startsWith('/')) return;
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== manifestPath) return next();
        const { files, clipIndexes } = scanHGRPAssets();
        const base = '/' + path.relative(packageRoot, HGRP_ASSET_ROOT).split(path.sep).join('/');
        const canonical = canonicalPaths(HGRP_ASSET_ROOT, files, hashes);
        const manifest: HGRPAssetManifest = {
          files: Object.fromEntries(
            files.map((file) => [file, `${base}/${canonical.get(file) ?? file}`]),
          ),
          clipIndexes,
        };
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(manifest));
      });
    },
  };
}
