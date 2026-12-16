import type { ParamSchema } from '@renderer/params/schema';

/** How the orbit camera answers the mouse, keys and touch, and the depth range it draws. */
export const CAMERA_HANDLING_PARAMS = {
  // Radians / units per pixel, the zoom per wheel unit; moveSpeed is units per second
  rotationSensitivity: { type: 'f32', default: 0.008, min: 0.001, max: 0.03, step: 0.001 },
  zoomSensitivity: { type: 'f32', default: 0.002, min: 0.0005, max: 0.02, step: 0.0005 },
  panSensitivity: { type: 'f32', default: 0.01, min: 0.001, max: 0.05, step: 0.001 },
  moveSpeed: { type: 'f32', default: 15, min: 0.5, max: 60, step: 0.5 },
  enableRotation: { type: 'bool', default: true },
  enableZoom: { type: 'bool', default: true },
  enablePan: { type: 'bool', default: true },
  minDistance: { type: 'f32', default: 1, min: 0.05, max: 10, step: 0.05 },
  maxDistance: { type: 'f32', default: 100, min: 5, max: 500, step: 5 },
  near: { type: 'f32', default: 0.1, min: 0.001, max: 5, step: 0.001 },
  far: { type: 'f32', default: 1000, min: 10, max: 5000, step: 10 },
} as const satisfies ParamSchema;
