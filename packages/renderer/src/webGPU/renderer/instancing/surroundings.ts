import type { InstanceIrradiance, InstanceSurroundings } from '../../../frame/types';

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

/** core/irradiance_volume_types.wgsl IrradianceVolume */
export const IRRADIANCE_VOLUME_FLOATS = 20;

/** A batch's irradiance volume as its shader reads it; all zero for a batch without. */
export function packIrradianceVolume(out: Float32Array, irradiance?: InstanceIrradiance): void {
  out.fill(0);
  if (!irradiance) return;
  const { toCells, size, reference } = irradiance;
  out.set([...toCells, ...size, 1 / reference]);
}
