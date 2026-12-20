// One published HGRP asset set: its manifest, opened once, and every read of a file in it. A
// reader names a file by its path under the hgrp root and gets its bytes; where and in what
// container a deployment published it is the set's business.
import {
  type ByteReport,
  type ByteSource,
  fetchBytes,
  readJson,
  urlByteSource,
} from '@renderer/assets/download';
import type { VfxLibrarySource } from './vfxLibrary';
import {
  type HGRPAssetKind,
  type HGRPAssetManifest,
  type HGRPFileLocation,
  hgrpAssetKind,
} from './manifest';
import { importHGRPPackKey, unsealHGRP } from './pack';

export interface HGRPAssetSet {
  readonly manifest: HGRPAssetManifest;
  /**
   * A file of the set by its path under the hgrp root; undefined when the set does not publish it.
   * `reader`: who asks (HGRPAssetManifest.readers), to read its own copy of a shared file, which
   * lies with the rest of what it reads.
   */
  file(path: string, reader?: string): ByteSource | undefined;
  /**
   * What fetching the files takes, each pack that holds some of them counted once; undefined when the
   * manifest does not say.
   */
  downloadBytes(paths: Iterable<string>): number | undefined;
  /** Every URL the set is served from (manifest, packs, loose files), the manifest's first. */
  urls(): string[];
  /** The files of a kind, path -> source, in manifest order; `folder` narrows to one folder. */
  filesOf(kind: HGRPAssetKind, folder?: string): Map<string, ByteSource>;
  /**
   * A cooked JSON file, read once per path. A file of another schema version throws, naming
   * the cook step that rewrites it (`rerun`); a failed read is not remembered, so a retry
   * reads again.
   */
  json<T extends { schemaVersion: number }>(
    path: string,
    schema: number,
    rerun: string,
  ): Promise<T>;
  /** The effect library's files (`_vfx/`), for renderer's createVfxLibrary. */
  vfxSource(): VfxLibrarySource;
}

const VFX_ROOT = '_vfx/';

export interface HGRPAssetSetOptions {
  fetchFn?: typeof fetch;
  // The deployment's pack key (pack.ts importHGRPPackKey): the manifest and every pack are
  // sealed with it. A set without one is served as loose files.
  key?: string;
}

export async function openHGRPAssetSet(
  manifestUrl: string,
  { fetchFn = fetch, key }: HGRPAssetSetOptions = {},
): Promise<HGRPAssetSet> {
  const response = await fetchFn(manifestUrl);
  if (!response.ok) {
    throw new Error(`[hgrp] asset manifest ${manifestUrl}: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!key) {
    return hgrpAssetSet(JSON.parse(new TextDecoder().decode(bytes)), manifestUrl, { fetchFn });
  }
  const packKey = await importHGRPPackKey(key);
  const manifest = JSON.parse(
    new TextDecoder().decode(await unsealHGRP(bytes, packKey)),
  ) as HGRPAssetManifest;
  return hgrpAssetSet(manifest, manifestUrl, { fetchFn, packKey });
}

// Packs whose unsealed payloads stay in memory after their reads finish, by total size: a unit's files are
// read close together, often one after another (a preset, then the model it describes)
const PACK_RETAIN_BYTES = 128 * 1024 * 1024;

class PackReader {
  private readonly fetches = new Map<number, Promise<Uint8Array>>();
  // Most recently used last
  private readonly retained = new Map<number, Uint8Array>();
  private retainedBytes = 0;

  constructor(
    private readonly urls: readonly string[],
    private readonly key: CryptoKey,
    private readonly fetchFn: typeof fetch,
  ) {}

  source(pack: number, offset: number, length: number, id: string): ByteSource {
    return {
      id,
      read: async (report) => {
        const payload = await this.pack(pack, report);
        // A copy: a reader may transfer what it is given, and the payload holds the pack's other
        // members
        return payload.slice(offset, offset + length);
      },
    };
  }

  // The pack's download is reported to the read that starts it; a read that joins it (or finds
  // it in memory) reports a file of no bytes, so a load's total counts each pack once
  private async pack(pack: number, report?: ByteReport): Promise<Uint8Array> {
    const held = this.retained.get(pack);
    if (held) {
      this.retained.delete(pack);
      this.retained.set(pack, held);
      report?.(0, 0);
      return held;
    }
    let fetching = this.fetches.get(pack);
    if (fetching) {
      const bytes = await fetching;
      report?.(0, 0);
      return bytes;
    }
    const url = this.urls[pack];
    if (url === undefined) throw new Error(`[hgrp] the manifest lists no pack ${pack}`);
    fetching = fetchBytes(url, report, this.fetchFn).then((sealed) => unsealHGRP(sealed, this.key));
    this.fetches.set(pack, fetching);
    try {
      const bytes = await fetching;
      this.retain(pack, bytes);
      return bytes;
    } finally {
      this.fetches.delete(pack);
    }
  }

  private retain(pack: number, bytes: Uint8Array): void {
    this.retained.set(pack, bytes);
    this.retainedBytes += bytes.byteLength;
    for (const [oldest, oldBytes] of this.retained) {
      if (this.retainedBytes <= PACK_RETAIN_BYTES || oldest === pack) break;
      this.retained.delete(oldest);
      this.retainedBytes -= oldBytes.byteLength;
    }
  }
}

export function hgrpAssetSet(
  manifest: HGRPAssetManifest,
  manifestUrl: string,
  { fetchFn = fetch, packKey }: { fetchFn?: typeof fetch; packKey?: CryptoKey } = {},
): HGRPAssetSet {
  const packUrls = (manifest.packs ?? []).map((pack) => new URL(pack, manifestUrl).href);
  const packs = packKey ? new PackReader(packUrls, packKey, fetchFn) : undefined;
  const sourceOf = (path: string, location: HGRPFileLocation): ByteSource => {
    if (typeof location === 'string') {
      return urlByteSource(new URL(location, manifestUrl).href, fetchFn);
    }
    if (!packs) throw new Error(`[hgrp] ${path} is packed, and the set was opened without a key`);
    const [pack, offset, length, id] = location;
    return packs.source(pack, offset, length, id);
  };
  const readerPacks = new Map(
    Object.entries(manifest.readers ?? {}).map(([reader, own]) => [reader, new Set(own)]),
  );
  // Where `reader`'s own copy of a file is; undefined when the file's first place serves it
  const copyOf = (path: string, reader: string): HGRPFileLocation | undefined => {
    const location = manifest.files[path];
    const own = readerPacks.get(reader);
    if (!own || location === undefined || typeof location === 'string') return undefined;
    const [first, , length, id, copies = []] = location;
    if (own.has(first)) return undefined;
    for (let k = 0; k < copies.length; k += 2) {
      if (own.has(copies[k])) return [copies[k], copies[k + 1], length, id];
    }
    return undefined;
  };
  const files = new Map<string, ByteSource>();
  const byKind = new Map<HGRPAssetKind, Map<string, ByteSource>>();
  for (const [path, location] of Object.entries(manifest.files)) {
    const source = sourceOf(path, location);
    files.set(path, source);
    const kind = hgrpAssetKind(path);
    if (!kind) continue;
    const ofKind = byKind.get(kind) ?? new Map<string, ByteSource>();
    ofKind.set(path, source);
    byKind.set(kind, ofKind);
  }
  const looseUrls = Object.values(manifest.files).flatMap((location) =>
    typeof location === 'string' ? [new URL(location, manifestUrl).href] : [],
  );
  const reads = new Map<string, Promise<unknown>>();
  const order = new Map(Object.keys(manifest.files).map((path, k) => [path, k]));

  const set: HGRPAssetSet = {
    manifest,
    file(path, reader) {
      const copy = reader === undefined ? undefined : copyOf(path, reader);
      return copy ? sourceOf(path, copy) : files.get(path);
    },
    downloadBytes(paths) {
      const { bytes } = manifest;
      if (!bytes) return undefined;
      let total = 0;
      const fetched = new Set<number>();
      for (const path of paths) {
        const location = manifest.files[path];
        if (location === undefined) continue;
        const at = typeof location === 'string' ? order.get(path)! : location[0];
        if (!fetched.has(at)) total += bytes[at];
        fetched.add(at);
      }
      return total;
    },
    urls: () => [manifestUrl, ...packUrls, ...looseUrls],
    filesOf(kind, folder) {
      const ofKind = byKind.get(kind) ?? new Map<string, ByteSource>();
      if (folder === undefined) return new Map(ofKind);
      const prefix = `${folder}/`;
      return new Map([...ofKind].filter(([path]) => path.startsWith(prefix)));
    },
    vfxSource: () => ({
      file: (path, reader) => set.file(VFX_ROOT + path, reader),
      paths: () =>
        [...files.keys()].flatMap((path) =>
          path.startsWith(VFX_ROOT) ? [path.slice(VFX_ROOT.length)] : [],
        ),
    }),
    json<T extends { schemaVersion: number }>(path: string, schema: number, rerun: string) {
      let read = reads.get(path) as Promise<T> | undefined;
      if (!read) {
        const source = files.get(path);
        read = (async () => {
          if (!source) throw new Error(`[hgrp] ${path} is not in the asset manifest`);
          const data = await readJson<T>(source);
          if (data.schemaVersion !== schema) {
            throw new Error(
              `[hgrp] ${path} schemaVersion ${data.schemaVersion}, expected ${schema} (re-run ${rerun})`,
            );
          }
          return data;
        })();
        read.catch(() => reads.delete(path));
        reads.set(path, read);
      }
      return read;
    },
  };
  return set;
}
