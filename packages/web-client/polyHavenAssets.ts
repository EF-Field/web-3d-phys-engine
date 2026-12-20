import fs from 'node:fs';
import path from 'node:path';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

// Poly Haven (CC0) assets the stages read, mirrored into a gitignored folder of the package on
// first request. An asset's 1k glTF package is not laid out on the CDN as its glTF's relative
// URIs expect (its textures live under another path), so a package is assembled from the
// asset's file listing (api.polyhaven.com/files/<id>): `<root>/<id>/<id>_1k.gltf` plus every
// file it includes at the path it names. A texture set's package carries its maps the same way
// (`<id>/textures/<id>_diff_1k.jpg`, ...). Requests outside the root, or for an asset already
// mirrored, fall through to the dev server's static files.

const API = 'https://api.polyhaven.com/files';
const RESOLUTION = '1k';

interface PolyHavenFile {
  url: string;
  include?: Record<string, { url: string }>;
}

export function polyHavenAssetsDevPlugin(): Plugin {
  let urlBase = '';
  let root = '';
  const pending = new Map<string, Promise<void>>();
  // The preview server serves the build as the dev server serves the source: both answer these
  const install = (server: ViteDevServer | PreviewServer) => {
    if (!urlBase.startsWith('/')) return;
    server.middlewares.use((req, res, next) => {
      const url = req.url?.split('?')[0] ?? '';
      if (!url.startsWith(urlBase + '/')) return next();
      const id = url.slice(urlBase.length + 1).split('/')[0];
      if (!/^[a-z0-9_]+$/.test(id) || fs.existsSync(path.join(root, id))) return next();
      let mirrored = pending.get(id);
      if (!mirrored) {
        mirrored = mirror(root, id).finally(() => pending.delete(id));
        pending.set(id, mirrored);
      }
      mirrored.then(
        () => next(),
        (error: Error) => {
          server.config.logger.error(`[polyhaven] ${id}: ${error.message}`);
          res.statusCode = 502;
          res.end(error.message);
        },
      );
    });
  };
  return {
    name: 'polyhaven-assets-dev',
    apply: 'serve',
    configResolved(config) {
      urlBase = config.env.VITE_POLYHAVEN_ASSETS_BASE ?? '';
      root = path.join(config.root, urlBase);
    },
    configureServer: install,
    configurePreviewServer: install,
  };
}

// Written beside the target and renamed into place, so a failed download leaves nothing behind
async function mirror(root: string, id: string): Promise<void> {
  const listing = (await fetchJSON(`${API}/${id}`)) as {
    gltf?: Record<string, { gltf?: PolyHavenFile }>;
  };
  const gltf = listing.gltf?.[RESOLUTION]?.gltf;
  if (!gltf) throw new Error(`no ${RESOLUTION} glTF package`);
  const staging = path.join(root, `.${id}.partial`);
  fs.rmSync(staging, { recursive: true, force: true });
  const files: [string, string][] = [
    [`${id}_${RESOLUTION}.gltf`, gltf.url],
    ...Object.entries(gltf.include ?? {}).map(([file, { url }]): [string, string] => [file, url]),
  ];
  for (const [file, url] of files) {
    const target = path.join(staging, file);
    if (!target.startsWith(staging + path.sep)) throw new Error(`bad include path ${file}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: ${response.status}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, new Uint8Array(await response.arrayBuffer()));
  }
  fs.renameSync(staging, path.join(root, id));
}

async function fetchJSON(url: string): Promise<unknown> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}
