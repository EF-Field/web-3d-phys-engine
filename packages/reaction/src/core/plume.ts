import { Physics } from '@physics';
import type { Body } from './body';
import type { Medium } from './medium';
import type { Rules } from './rules';
import type { Substance } from './substance';
import { vaporPressure } from './vapor';

// Points of the mixing line the condensation is looked for at
const MIXING_SAMPLES = 24;

/**
 * The gases rising off a body, as a thing to be seen: how wide, how fast, and how much light
 * they block. Derived from the rates of the body's last step, like the flame.
 */
export interface Plume {
  // m: the width at the source
  diameter: number;
  // m/s upward at the source
  velocity: number;
  // K of the gas at the source
  temperature: number;
  // 1/m at the source: light blocked per meter of path by what stays in the air (smoke)
  haze: number;
  // Share of the light the haze blocks that it scatters: 1 white, 0 black
  hazeAlbedo: number;
  // 1/m at the source, and the scattered share, of the droplets condensing vapour forms
  fog: number;
  fogAlbedo: number;
  // The droplets last while the plume's gas is more than this share of the mixture with air:
  // thinned further, the mixture is no longer saturated and they evaporate again
  clears: number;
}

export function noPlume(): Plume {
  return {
    diameter: 0,
    velocity: 0,
    temperature: NaN,
    haze: 0,
    hazeAlbedo: 0,
    fog: 0,
    fogAlbedo: 0,
    clears: 0,
  };
}

export interface Condensation {
  // Share of the vapour given off that is droplets where the cloud is thickest
  share: number;
  // Share of the plume's gas in the mixture below which there are no droplets
  clears: number;
}

/**
 * What becomes of a vapour as it mixes into the air. Leaving the surface it is at the
 * surface's temperature and at its saturation pressure there; mixing with air moves both in
 * a straight line toward the air's. Saturation pressure bends upward with temperature, so the
 * line can pass above it: there the excess is fog, and further along, thinner, it is vapour
 * again. A kettle steams and a warm puddle does not for this reason, and breath shows on a
 * cold day.
 */
export function condensation(
  substance: Substance,
  surfaceTemperature: number,
  medium: Medium,
): Condensation {
  const warm = vaporPressure(substance, surfaceTemperature, medium.pressure);
  const ambient = medium.vapor[substance.index];
  let share = 0;
  let clears = 1;
  for (let i = 1; i < MIXING_SAMPLES; i++) {
    // Samples crowd toward the thin end, where the cloud ends
    const f = (i / MIXING_SAMPLES) ** 2;
    const temperature = medium.temperature + f * (surfaceTemperature - medium.temperature);
    const pressure = ambient + f * (warm - ambient);
    const excess = pressure - vaporPressure(substance, temperature, medium.pressure);
    if (!(excess > 0)) continue;
    // Of the vapour in the mixture, the part that came from the body is f · warm
    share = Math.max(share, Math.min(1, excess / (f * warm)));
    clears = Math.min(clears, f);
  }
  return share > 0 ? { share, clears } : { share: 0, clears: 0 };
}

/**
 * The plume over the body from what it gives off. The gas rises at the speed buoyancy gives
 * it over the source's width, w = sqrt(g D ΔT / T): from the flame's temperature over a flame,
 * the body's otherwise. Spread over the source's cross-section at that speed, each gas has a
 * concentration, and with its optics a share in the extinction.
 */
export function measurePlume(rules: Rules, body: Body, medium: Medium): void {
  const { plume, flows, flame } = body;
  const settings = rules.content.plume;
  let haze = 0;
  let hazeScattered = 0;
  let fog = 0;
  let fogScattered = 0;
  let clears = 0;
  for (const substance of rules.substances) {
    const rate = flows.emission[substance.index];
    const optics = settings.optics[substance.id];
    if (!(rate > 0) || !optics) continue;
    if (optics.condenses) {
      // Vapour is born at the liquid's surface, which is never above the boiling point
      // however hot the body under it is
      const born = Math.min(body.temperature, substance.def.thermo.boil!.temperature);
      const droplets = condensation(substance, born, medium);
      fog += rate * droplets.share * optics.extinction;
      fogScattered += rate * droplets.share * optics.extinction * optics.albedo;
      clears = Math.max(clears, droplets.clears);
    } else {
      haze += rate * optics.extinction;
      hazeScattered += rate * optics.extinction * optics.albedo;
    }
  }
  const diameter = Math.sqrt(body.area / Math.PI);
  if (!(haze + fog > 0) || !(diameter > 0)) {
    Object.assign(plume, noPlume());
    return;
  }
  const temperature = flame.power > 0 ? flame.temperature : body.temperature;
  const lift = Math.max(0, (temperature - medium.temperature) / medium.temperature);
  const velocity = Math.max(settings.stillRise, Math.sqrt(Physics.const.GRAVITY * diameter * lift));
  // m³/s of plume at the source
  const flux = ((Math.PI * diameter * diameter) / 4) * velocity;
  plume.diameter = diameter;
  plume.velocity = velocity;
  plume.temperature = temperature;
  plume.haze = haze / flux;
  plume.hazeAlbedo = haze > 0 ? hazeScattered / haze : 0;
  plume.fog = fog / flux;
  plume.fogAlbedo = fog > 0 ? fogScattered / fog : 0;
  plume.clears = clears;
}

/**
 * m above the source at which the plume can no longer be seen. Its radius grows by
 * `entrainment` per meter and the gas it carries spreads over the wider section: its share of
 * the mixture falls as (source width / width)², the optical depth across as source width /
 * width. Haze is seen until its depth across is `faint`; fog until then or until it clears.
 */
export function plumeReach(rules: Rules, plume: Plume, faint: number): number {
  if (!(plume.diameter > 0)) return 0;
  const widening = (across: number): number => Math.max(1, across / faint);
  let wider = widening(plume.haze * plume.diameter);
  if (plume.fog > 0) {
    const cleared = 1 / Math.sqrt(plume.clears);
    wider = Math.max(wider, Math.min(widening(plume.fog * plume.diameter), cleared));
  }
  return (plume.diameter * (wider - 1)) / (2 * rules.content.plume.entrainment);
}
