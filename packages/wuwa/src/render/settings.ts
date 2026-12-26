import { paramDefaults, type ParamSchema, type ParamValues } from '@renderer/params/schema';
import { wuwaCalibrationDefaults, type WuwaCalibrationValues } from './calibration';

/** How the family's passes draw. The depth pre-draw leaves the picture the same. */
export const WUWA_PASS_PARAMS = {
  depthPrepass: {
    type: 'bool',
    default: true,
    description: 'Lay the character depth first, so each pixel is shaded once',
  },
} as const satisfies ParamSchema;

/**
 * The wuwa family's presentation knobs: what a stage dials and the family's draws read each
 * frame — the pass switches and the calibration block (calibration.ts), which the binder writes
 * into every material's params. One object per family instance (createWuwaMaterialFamily),
 * owned by whoever created it.
 */
export type WuwaRenderSettings = ParamValues<typeof WUWA_PASS_PARAMS> & {
  calibration: WuwaCalibrationValues;
};

export function createWuwaRenderSettings(): WuwaRenderSettings {
  return { ...paramDefaults(WUWA_PASS_PARAMS), calibration: wuwaCalibrationDefaults() };
}
