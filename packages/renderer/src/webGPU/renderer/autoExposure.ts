import { sceneSettings } from './sceneSettings';

/**
 * An exposure set by the picture itself: the meter (passes/ExposureMeterPass.ts) counts what the
 * scene drew into stops, and the exposure moves toward the one that brings its mean to the key.
 */
export interface AutoExposure {
  /** Stops added to what the meter asks for */
  compensation: number;
  /** The shares of the metered pixels left out, the darkest and the brightest, each 0..1 */
  ignored: readonly [number, number];
  /** How fast the exposure follows the meter brightening and darkening, per second */
  speedUp: number;
  speedDown: number;
}

// The luminance the metered mean is exposed to, in the stored scene color's units
const KEY = 0.18;

/** The meter's bins: their lower edge in stops, and how many to a stop. */
export const EXPOSURE_METER_RANGE = { firstStop: -12, binsPerStop: 4, bins: 64 };

/** The auto exposure in force: undefined while the stage's own exposure stands. */
export const autoExposure = {
  settings: undefined as AutoExposure | undefined,
  // The metered mean in stops, of the last histogram read back; undefined with nothing drawn
  metered: undefined as number | undefined,
  // Where the exposure has got to, in stops
  current: undefined as number | undefined,
};

/** The mean in stops of a histogram, the ignored shares left out at both ends. */
export function meteredStops(
  histogram: ArrayLike<number>,
  ignored: readonly [number, number],
): number | undefined {
  let total = 0;
  for (let i = 0; i < histogram.length; i++) total += histogram[i];
  if (total === 0) return undefined;
  const from = total * ignored[0];
  const to = total * (1 - ignored[1]);
  const { firstStop, binsPerStop } = EXPOSURE_METER_RANGE;
  let seen = 0;
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < histogram.length; i++) {
    const kept = Math.min(seen + histogram[i], to) - Math.max(seen, from);
    seen += histogram[i];
    if (kept <= 0) continue;
    sum += kept * (firstStop + (i + 0.5) / binsPerStop);
    weight += kept;
  }
  return weight > 0 ? sum / weight : undefined;
}

/** Moves the exposure `dt` seconds on toward what the meter asks for. */
export function advanceExposure(dt: number): void {
  const { settings, metered } = autoExposure;
  if (!settings || metered === undefined) {
    if (!settings) autoExposure.current = undefined;
    return;
  }
  const target = Math.log2(KEY) - metered + settings.compensation;
  const current = autoExposure.current;
  if (current === undefined) {
    autoExposure.current = target;
    return;
  }
  const speed = target > current ? settings.speedUp : settings.speedDown;
  autoExposure.current = current + (target - current) * (1 - Math.exp(-speed * dt));
}

/** The pre-exposure the scene color is shown at this frame. */
export function sceneExposure(): number {
  const { settings, current } = autoExposure;
  return settings && current !== undefined ? 2 ** current : sceneSettings.exposure;
}
