// GPU pass timings (webGPU/core/GPUPassTimer): the switch and the latest report, module-scoped
// like sceneSettings so a UI or an automated client reads them without holding the renderer.

export const gpuTimingSettings = {
  // Off by default: timing resolves and maps a buffer every frame
  enabled: false,
};

export interface GPUTimingReport {
  /** Frames the means are taken over */
  frames: number;
  /** Mean GPU milliseconds each pass adds to a frame, by label (passes sharing one summed) */
  passes: Record<string, number>;
  /** Sum of the passes */
  total: number;
  /** First pass begin to last pass end, idle gaps between passes included */
  span: number;
}

let latest: GPUTimingReport | undefined;
const listeners = new Set<(report: GPUTimingReport) => void>();

export function publishGPUTimings(report: GPUTimingReport): void {
  latest = report;
  for (const listener of listeners) listener(report);
}

export function latestGPUTimings(): GPUTimingReport | undefined {
  return latest;
}

/** Called with every report; returns the unsubscribe. */
export function onGPUTimings(listener: (report: GPUTimingReport) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The next report, with timing switched on. The first report after switching on covers only
 * frames encoded with timing, so it is already a clean window.
 */
export function nextGPUTimings(): Promise<GPUTimingReport> {
  gpuTimingSettings.enabled = true;
  return new Promise((resolve) => {
    const unsubscribe = onGPUTimings((report) => {
      unsubscribe();
      resolve(report);
    });
  });
}
