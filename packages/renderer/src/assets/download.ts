// Byte-level progress for asset downloads. `total` is the sum of the sizes known so far: a
// file whose Content-Length has not arrived (or that is content-encoded, where the header
// counts encoded bytes) contributes what it has received, so the figure never overshoots.
export interface DownloadProgress {
  loaded: number;
  total: number;
  files: number;
  filesDone: number;
}

export type ByteReport = (loaded: number, total: number | undefined) => void;

// A browser refuses requests past a few thousand outstanding, which a level's files are; a server
// answers far fewer at once, so those beyond wait here
const MAX_REQUESTS = 256;
// A smaller file is told of once, whole: reading thousands of them chunk by chunk costs more than
// the download
const CHUNKED_MIN_BYTES = 8 * 1024 * 1024;
let requests = 0;
const waiting: (() => void)[] = [];

/** A file's bytes, with its turn taken among all that are asked for. */
export async function fetchBytes(
  url: string,
  report?: ByteReport,
  fetchFn: typeof fetch = fetch,
): Promise<Uint8Array> {
  const tracks = [...meters].map((meter) => meter.track());
  const metered: ByteReport | undefined =
    tracks.length === 0
      ? report
      : (loaded, total) => {
          report?.(loaded, total);
          for (const track of tracks) track(loaded, total);
        };
  if (requests < MAX_REQUESTS) requests++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await requestBytes(url, metered, fetchFn);
  } catch (error) {
    // A meter stops waiting for a download that failed: it brought nothing
    for (const track of tracks) track(0, 0);
    throw error;
  } finally {
    // The slot goes straight to the next in line
    const next = waiting.shift();
    if (next) next();
    else requests--;
  }
}

async function requestBytes(
  url: string,
  report: ByteReport | undefined,
  fetchFn: typeof fetch,
): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
  }
  const header = response.headers.get('Content-Length');
  const total = header && !response.headers.get('Content-Encoding') ? Number(header) : undefined;
  if (!report || !response.body || (total !== undefined && total < CHUNKED_MIN_BYTES)) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    report?.(bytes.byteLength, bytes.byteLength);
    return bytes;
  }

  report(0, total);

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    report(loaded, total);
  }

  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  report(loaded, loaded);
  return bytes;
}

/**
 * Where an asset's bytes come from, whatever holds them (a loose file, a member of a pack):
 * `id` names the content — the key every cache and registration of it uses — and `read`
 * delivers its original bytes.
 */
export interface ByteSource {
  readonly id: string;
  read(report?: ByteReport): Promise<Uint8Array>;
}

/** A file served at its own URL. */
export function urlByteSource(url: string, fetchFn: typeof fetch = fetch): ByteSource {
  return { id: url, read: (report) => fetchBytes(url, report, fetchFn) };
}

/** A source's bytes as JSON (UTF-8). */
export async function readJson<T>(source: ByteSource): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await source.read())) as T;
}

/** Sums the downloads of one load into a single progress figure. */
export class DownloadTally {
  // Kept as they change: a level reports thousands of files chunk by chunk
  private readonly sum: DownloadProgress = { loaded: 0, total: 0, files: 0, filesDone: 0 };

  constructor(private readonly onChange: (progress: DownloadProgress) => void) {}

  track(): ByteReport {
    const entry = { loaded: 0, total: 0, done: false };
    this.sum.files += 1;
    return (loaded, total) => {
      const size = total ?? loaded;
      const done = total !== undefined && loaded >= total;
      this.sum.loaded += loaded - entry.loaded;
      this.sum.total += size - entry.total;
      this.sum.filesDone += Number(done) - Number(entry.done);
      Object.assign(entry, { loaded, total: size, done });
      this.onChange(this.progress());
    };
  }

  progress(): DownloadProgress {
    return { ...this.sum };
  }
}

export interface DownloadMeter {
  progress(): DownloadProgress;
  /** Downloads it counts that are still under way. */
  readonly active: number;
  close(): void;
}

const meters = new Set<{ track(): ByteReport }>();

/**
 * Counts every download (fetchBytes) that starts while it is open, whoever asks for it: what a
 * load takes off the network is then one figure, with no step of the load reporting its own.
 * Loads that run side by side each count what starts during them, a file both wait for included.
 * `onChange` hears a download start as well as its bytes arrive, until the meter is closed: one
 * still under way then is no longer the load's.
 */
export function meterDownloads(onChange: () => void): DownloadMeter {
  const changed = () => {
    if (meters.has(meter)) onChange();
  };
  const tally = new DownloadTally(changed);
  const meter = {
    track(): ByteReport {
      const report = tally.track();
      changed();
      return report;
    },
  };
  meters.add(meter);
  return {
    progress: () => tally.progress(),
    get active() {
      const { files, filesDone } = tally.progress();
      return files - filesDone;
    },
    close: () => {
      meters.delete(meter);
    },
  };
}
