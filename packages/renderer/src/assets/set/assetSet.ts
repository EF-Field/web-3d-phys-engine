// One published asset set: its manifest, opened once, and every read of a file in it. A reader
// names a file by its path under the set's root and gets its bytes; where and in what container
// a deployment published it is the set's business.
import { type ByteReport, type ByteSource, fetchBytes, readJson, urlByteSource } from '../download';
import type { AssetManifest, FileLocation } from './manifest';
import type { PackReader, PackReaderLoader } from './pack';

export interface AssetSet<M extends AssetManifest = AssetManifest> {
  readonly manifest: M;
  /**
   * A file of the set by its path under the set's root; undefined when the set does not publish
   * it. `reader`: who asks (AssetManifest.readers), to read its own copy of a shared file, which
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
}

export interface AssetSetOptions {
  fetchFn?: typeof fetch;
  // The deployment's pack reader (pack.ts): the manifest and every pack are opened with it. A set
  // without one is served as loose files.
  readerLoader?: PackReaderLoader;
}

/** Opens the set whose manifest is at `manifestUrl`, sealed when a reader is given. */
export async function openAssetSet<M extends AssetManifest>(
  manifestUrl: string,
  { fetchFn = fetch, readerLoader }: AssetSetOptions = {},
): Promise<AssetSet<M>> {
  const [bytes, packReader] = await Promise.all([
    fetchManifest(manifestUrl, fetchFn),
    readerLoader?.(),
  ]);
  const payload = packReader ? await packReader.unseal(bytes) : bytes;
  const manifest = JSON.parse(new TextDecoder().decode(payload)) as M;
  return assetSet(manifest, manifestUrl, { fetchFn, packReader });
}

async function fetchManifest(url: string, fetchFn: typeof fetch): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`[asset set] manifest ${url}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// Packs whose unsealed payloads stay in memory after their reads finish, by total size: a unit's files are
// read close together, often one after another (a preset, then the model it describes)
const PACK_RETAIN_BYTES = 128 * 1024 * 1024;

class PackFetcher {
  private readonly fetches = new Map<number, Promise<Uint8Array>>();
  // Most recently used last
  private readonly retained = new Map<number, Uint8Array>();
  private retainedBytes = 0;

  constructor(
    private readonly urls: readonly string[],
    private readonly reader: PackReader,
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
    if (url === undefined) throw new Error(`[asset set] the manifest lists no pack ${pack}`);
    fetching = fetchBytes(url, report, this.fetchFn).then((sealed) => this.reader.unseal(sealed));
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

/** The set `manifest` describes, its URLs resolved against `manifestUrl`. */
export function assetSet<M extends AssetManifest>(
  manifest: M,
  manifestUrl: string,
  { fetchFn = fetch, packReader }: { fetchFn?: typeof fetch; packReader?: PackReader } = {},
): AssetSet<M> {
  const packUrls = (manifest.packs ?? []).map((pack) => new URL(pack, manifestUrl).href);
  const packs = packReader ? new PackFetcher(packUrls, packReader, fetchFn) : undefined;
  const sourceOf = (path: string, location: FileLocation): ByteSource => {
    if (typeof location === 'string') {
      return urlByteSource(new URL(location, manifestUrl).href, fetchFn);
    }
    if (!packs)
      throw new Error(`[asset set] ${path} is packed, and the set was opened without a reader`);
    const [pack, offset, length, id] = location;
    return packs.source(pack, offset, length, id);
  };
  const readerPacks = new Map(
    Object.entries(manifest.readers ?? {}).map(([reader, own]) => [reader, new Set(own)]),
  );
  // Where `reader`'s own copy of a file is; undefined when the file's first place serves it
  const copyOf = (path: string, reader: string): FileLocation | undefined => {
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
  for (const [path, location] of Object.entries(manifest.files)) {
    files.set(path, sourceOf(path, location));
  }
  const looseUrls = Object.values(manifest.files).flatMap((location) =>
    typeof location === 'string' ? [new URL(location, manifestUrl).href] : [],
  );
  const reads = new Map<string, Promise<unknown>>();
  const order = new Map(Object.keys(manifest.files).map((path, k) => [path, k]));

  return {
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
    json<T extends { schemaVersion: number }>(path: string, schema: number, rerun: string) {
      let read = reads.get(path) as Promise<T> | undefined;
      if (!read) {
        const source = files.get(path);
        read = (async () => {
          if (!source) throw new Error(`[asset set] ${path} is not in the asset manifest`);
          const data = await readJson<T>(source);
          if (data.schemaVersion !== schema) {
            throw new Error(
              `[asset set] ${path} schemaVersion ${data.schemaVersion}, expected ${schema} (re-run ${rerun})`,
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
}
