import type { GPUFailure } from '../GPUFailure';
import { InstanceDescriptor } from './descriptor';

export interface WebGPUContextOptions {
  powerPreference?: GPUPowerPreference;
  forceFallbackAdapter?: boolean;
  requiredFeatures?: GPUDeviceDescriptor['requiredFeatures'];
  // Requested where the adapter has them, left out where it does not
  optionalFeatures?: readonly GPUFeatureName[];
  requiredLimits?: Record<string, number>;
  // Called once if the device is lost, but not when the context destroys it
  onDeviceLost?: (failure: GPUFailure) => void;
}

export interface RenderBatch {
  id: string;
  instances: InstanceDescriptor[];
}
