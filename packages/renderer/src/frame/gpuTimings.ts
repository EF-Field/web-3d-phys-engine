// GPU pass timings (webGPU/core/GPUPassTimer): the switch and the latest report, module-scoped
// like sceneSettings so a UI or an automated client reads them without holding the renderer.

export const gpuTimingSettings = {
  // Off by default: timing resolves and maps a buffer every frame
  enabled: false,
  // Each compute job (cloth, cull, a field simulation) in a pass of its own, timed as
  // `compute:<job>`. Off by default: the passes cost their boundaries
  computeJobs: false,
};

export interface GPUTimingReport {
  /** Frames the means are taken over */
  frames: number;
  /** Mean GPU milliseconds each pass adds to a frame, by label (passes sharing one summed) */
  passes: Record<string, number>;
  /** Mean steps a frame the passes ran, by label: a simulation's, 1 a pass for any other */
  steps: Record<string, number>;
  /** Sum of the passes */
  total: number;
  /** First pass begin to last pass end, idle gaps between passes included */
  span: number;
  /**
   * Mean milliseconds a frame's first pass began ahead of the end of the frame before it: time
   * the GPU worked on both, which the first passes' times hold
   */
  overlap: number;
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
