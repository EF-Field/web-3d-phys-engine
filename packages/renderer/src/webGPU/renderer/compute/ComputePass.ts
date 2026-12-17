import { gpuTimingSettings } from '../../../frame/gpuTimings';
import { Inject, ServiceTokens } from '../../core/decorators';
import { GPUPassTimer } from '../../core/GPUPassTimer';
import type { ComputeFrame, ComputeJobs, ComputeStage } from './ComputeStage';

/**
 * The frame's compute work, encoded ahead of every render pass so they read its results. The
 * stages' order is their dependency order. A frame without work opens no pass: on a tiled GPU an
 * empty compute pass still splits the render passes around it.
 */
export class ComputePass {
  private readonly active: ComputeStage[] = [];

  @Inject(ServiceTokens.GPU_PASS_TIMER) private accessor gpuPassTimer!: GPUPassTimer;

  constructor(private readonly stages: readonly ComputeStage[]) {}

  async preload(frame: ComputeFrame): Promise<void> {
    await Promise.all(this.stages.map((stage) => stage.preload(frame)));
  }

  prepare(frame: ComputeFrame): void {
    this.active.length = 0;
    for (const stage of this.stages) {
      if (stage.prepare(frame)) this.active.push(stage);
    }
  }

  encode(commandEncoder: GPUCommandEncoder): void {
    if (this.active.length === 0) return;
    const begin = (label: string, steps?: number) =>
      commandEncoder.beginComputePass({
        label: 'compute_pass',
        timestampWrites: this.gpuPassTimer.timestampWrites(commandEncoder, label, steps),
      });
    if (gpuTimingSettings.computeJobs) {
      let open: GPUComputePassEncoder | undefined;
      const jobs: ComputeJobs = {
        pass: (label, steps) => {
          open?.end();
          open = begin(`compute:${label}`, steps);
          return open;
        },
      };
      for (const stage of this.active) stage.encode(jobs);
      open?.end();
      return;
    }
    const pass = begin('compute');
    for (const stage of this.active) stage.encode({ pass: () => pass });
    pass.end();
  }
}
