import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

const CONTENT_TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.gltf': 'model/gltf+json',
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
};

// The asset sets are gitignored folders under the package's `assets/`, which the dev server
// serves with the rest of the package root and no build copies. The preview server serves the
// build alone, so this hands out those folders beside it: a preview reads the same loose set.
export function looseAssetsPreviewPlugin(): Plugin {
  let root = '';
  return {
    name: 'loose-assets-preview',
    apply: 'serve',
    configResolved(config) {
      root = path.join(config.root, 'assets');
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = decodeURIComponent(req.url?.split('?')[0] ?? '');
        if (!url.startsWith('/assets/')) return next();
        const file = path.join(root, url.slice('/assets/'.length));
        // The build's own chunks live under the same URL prefix: what is no loose file is theirs
        if (!file.startsWith(root + path.sep)) return next();
        fs.stat(file, (error, stat) => {
          if (error || !stat.isFile()) return next();
          res.setHeader(
            'Content-Type',
            CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
          );
          res.setHeader('Content-Length', stat.size);
          res.setHeader('Cache-Control', 'no-cache');
          fs.createReadStream(file).pipe(res);
        });
      });
    },
  };
}
