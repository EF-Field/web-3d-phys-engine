import { Physics } from '@physics';
import type { Flame } from '../core/flame';
import type { ParamValues } from '@renderer/params/schema';
import { incandescence } from './glow';
import type { FLAME_VOLUME_PARAMS } from './params';

/**
 * A flame as the box the flame volume shader marches (FLAME_VOLUME_SHADER_ID): the box's size,
 * where its middle lies from the middle of the fire's base (along the wind, and up), and the
 * shader's parameters.
 */
export interface FlameVolume {
  size: [number, number, number];
  along: number;
  up: number;
  params: Partial<ParamValues<typeof FLAME_VOLUME_PARAMS>>;
}

/**
 * The volume of `flame` drawn over a base `width` wide, `unitsPerMeter` drawn units a metre, in
 * a wind of `wind` m/s along x. The wind leans it: the gas rises at about sqrt(g L) and is
 * carried along at the wind's speed.
 */
export function flameVolume(
  flame: Pick<Flame, 'height' | 'temperature' | 'emissivity'>,
  width: number,
  unitsPerMeter: number,
  wind: number,
  seed: number,
): FlameVolume {
  const rising = Math.sqrt(Physics.const.GRAVITY * flame.height);
  const length = flame.height * unitsPerMeter;
  const height = (length * rising) / Math.hypot(rising, wind);
  const carried = (length * wind) / Math.hypot(rising, wind);
  // The box holds the flame's base with room to sway, and is never a needle
  const span = Math.max(1.5 * width, 0.4 * height);
  const across = span + Math.abs(carried);
  const detail = 3;
  // The noise climbs at about half the speed a buoyant plume reaches over the flame's height
  const speed = 0.5 * Math.sqrt(Physics.const.GRAVITY * flame.height);
  return {
    size: [across, height, span],
    along: carried / 2,
    up: height / 2,
    params: {
      core_color: incandescence(flame.temperature),
      tip_color: incandescence(0.72 * flame.temperature),
      base_color: [0.08, 0.2, 0.9],
      level: 2.2,
      opacity: 6 / span,
      veil: Math.min(1, 0.25 + 4 * flame.emissivity),
      premix: 0.6,
      rise: (speed / flame.height) * (height / span) * detail,
      detail,
      lean: carried / across,
      slim: across / span,
      seed,
    },
  };
}
