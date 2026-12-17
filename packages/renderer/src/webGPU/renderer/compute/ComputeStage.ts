import type { FrameData } from '../../../frame/types';
import type { CullView } from './cull/InstanceCullStage';

/**
 * What of a frame the compute stages read: their jobs, the frame's identity, and the views its
 * instance cull sets are drawn from.
 */
export type ComputeFrame = Pick<
  FrameData,
  'cloth' | 'factories' | 'fields' | 'globalUniforms' | 'instances'
> & {
  cullViews: readonly CullView[];
};

/** The pass a stage's jobs are recorded into. */
export interface ComputeJobs {
  /**
   * The pass to record the job `label` names into. It may be another pass than the last job's
   * (each job is timed in one of its own when asked, gpuTimingSettings.computeJobs), so a job
   * sets its pipeline and bind groups itself. `steps` is how many steps the job runs.
   */
  pass(label: string, steps?: number): GPUComputePassEncoder;
}

/**
 * One kind of per-frame GPU work whose result only the GPU reads this frame (a CPU reader
 * would get it a frame late). ComputePass runs the stages in a fixed order, before any render
 * pass, in one compute pass.
 */
export interface ComputeStage {
  /** Builds the pipelines and the static data of the frame's work, off the frame path. */
  preload(frame: ComputeFrame): Promise<void>;
  /**
   * Finds or creates the frame's resources and writes its inputs; whether it dispatches this
   * frame. Runs before anything is encoded.
   */
  prepare(frame: ComputeFrame): boolean;
  /** Records the dispatches prepare found; allocates nothing. */
  encode(jobs: ComputeJobs): void;
}
