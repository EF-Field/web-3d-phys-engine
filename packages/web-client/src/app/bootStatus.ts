import { GPUFailure, type GPUFailureReason } from '@renderer/webGPU/core/GPUFailure';
import { createStore } from 'zustand/vanilla';

/** How far the page is with opening its stage: the workbench is up before any of it is done. */
export interface BootStatus {
  // The renderer has put its first frame on screen
  renderer: boolean;
  // The asset set is open and its roster read (a stage without one: as soon as it runs)
  assets: boolean;
  // Why the stage will not open, or stopped; empty while it runs or may yet
  error: string;
  // Set when it is for want of a GPU, which the visitor can do something about
  gpuFailure?: GPUFailureReason;
}

export const bootStatus = createStore<BootStatus>()(() => ({
  renderer: false,
  assets: false,
  error: '',
}));

export const isBooted = ({ renderer, assets }: BootStatus): boolean => renderer && assets;

/** Records why the stage failed. What fails after the GPU did follows from it and is not told. */
export function reportStageFailure(error: unknown): void {
  if (bootStatus.getState().gpuFailure) return;
  bootStatus.setState({
    error: error instanceof Error ? error.message : String(error),
    gpuFailure: error instanceof GPUFailure ? error.reason : undefined,
  });
}
