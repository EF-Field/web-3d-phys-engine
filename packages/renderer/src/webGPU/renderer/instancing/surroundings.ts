import type { InstanceSurroundings } from '../../../frame/types';

/** core/surroundings_types.wgsl Surroundings */
export const SURROUNDINGS_FLOATS = 40;
const IRRADIANCE_AT = 12;

/** A batch's surroundings as its shader reads them; all zero for a batch without. */
export function packSurroundings(out: Float32Array, surroundings?: InstanceSurroundings): void {
  out.fill(0);
  if (!surroundings) return;
  const { center, box, intensity, irradiance } = surroundings;
  out.set([center[0], center[1], center[2], intensity], 0);
  if (box) {
    out.set([box.min[0], box.min[1], box.min[2], 1], 4);
    out.set([box.max[0], box.max[1], box.max[2], 0], 8);
  }
  out.set(irradiance, IRRADIANCE_AT);
}
