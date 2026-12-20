/** What the page holds in memory, as far as the browser tells. */
export interface MemoryReading {
  bytes: number;
  /** `measured`: the whole page, workers included (needs cross-origin isolation); `heap`: the main JS heap only */
  source: 'measured' | 'heap';
}

interface MeasureMemory {
  measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
  memory?: { usedJSHeapSize: number };
}

/**
 * The page's memory use. The full measurement waits for a garbage collection, so it may take a
 * few seconds to answer; undefined when the browser offers neither reading.
 */
export async function readMemory(): Promise<MemoryReading | undefined> {
  const perf = performance as Performance & MeasureMemory;
  if (perf.measureUserAgentSpecificMemory && globalThis.crossOriginIsolated) {
    try {
      return { bytes: (await perf.measureUserAgentSpecificMemory()).bytes, source: 'measured' };
    } catch {
      // A page that lost its isolation refuses; the heap reading still answers
    }
  }
  if (perf.memory) return { bytes: perf.memory.usedJSHeapSize, source: 'heap' };
  return undefined;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
