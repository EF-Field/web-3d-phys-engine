import type { EquirectImage } from '../../assets/hdr';
import { paramDefaults, type ParamSchema, type ParamValues } from '../../params/schema';

export type EnvironmentSource = 'hdri' | 'procedural';

type Rgb = [number, number, number];

/**
 * The physical atmosphere's parameters a user sets (shaders/lighting/atmosphere.wgsl), SI; its
 * sun is the key light (sceneSettings.lightDirection). The air's molecules are the planet's
 * (EARTH below); the aerosols are given by the meteorological visibility they leave.
 */
export const ATMOSPHERE_PARAMS = {
  // m: the distance at which a dark object fades into the horizon sky (Koschmieder: 3.912 / the
  // ground's extinction); 20-60 km on a clear day, a few km in haze
  visibility: { type: 'f32', default: 60000, min: 1000, max: 250000, step: 500 },
  // The share of the aerosols' extinction that scatters rather than absorbs
  aerosolAlbedo: { type: 'f32', default: 0.9, min: 0.5, max: 1, step: 0.01 },
  // m: the aerosols' scale height
  aerosolHeight: { type: 'f32', default: 1200, min: 200, max: 5000, step: 50 },
  // The Henyey-Greenstein asymmetry of the aerosols' scattering: how forward their glow is
  mieAnisotropy: { type: 'f32', default: 0.8, min: 0, max: 0.95, step: 0.01 },
  ozone: { type: 'bool', default: true },
  groundAlbedo: { type: 'color', default: [0.25, 0.24, 0.2] },
  // Degrees: the sun's angular diameter
  sunDiameter: { type: 'f32', default: 0.53, min: 0.2, max: 5, step: 0.01 },
} as const satisfies ParamSchema;

export type AtmosphereParams = ParamValues<typeof ATMOSPHERE_PARAMS>;

/**
 * One layer of clouds in the atmosphere (shaders/lighting/clouds.wgsl), SI: the air's water
 * between two altitudes, shaped by noise and laid out by a weather map, carried by the wind at
 * its height.
 */
export const CLOUD_PARAMS = {
  enabled: { type: 'bool', default: true },
  // The share of the sky the layer covers
  coverage: { type: 'f32', default: 0.35, min: 0, max: 1, step: 0.01 },
  // m: the layer's base above the ground and its thickness
  base: { type: 'f32', default: 1500, min: 200, max: 8000, step: 50 },
  thickness: { type: 'f32', default: 1500, min: 100, max: 8000, step: 50 },
  // 1/m: the extinction of the cloud's water at full density; cumulus 0.03-0.1
  extinction: { type: 'f32', default: 0.05, min: 0.005, max: 0.2, step: 0.005 },
  // From flat stratus (0) through cumulus to towering cumulonimbus (1): how high the layer's
  // clouds reach within it
  type: { type: 'f32', default: 0.6, min: 0, max: 1, step: 0.01 },
  // m/s, and degrees from +z toward +x: the wind at the layer
  windSpeed: { type: 'f32', default: 8, min: 0, max: 60, step: 0.5 },
  windHeading: { type: 'f32', default: 60, min: 0, max: 360, step: 1 },
} as const satisfies ParamSchema;

export type CloudParams = ParamValues<typeof CLOUD_PARAMS>;

// The planet: radii and the observer's height in m, coefficients in 1/m at the ground
// (Bruneton 2017's Earth, the values Hillaire 2020 uses)
const EARTH = {
  groundRadius: 6_360_000,
  topRadius: 6_460_000,
  observerHeight: 20,
  rayleighScattering: [5.802e-6, 13.558e-6, 33.1e-6] as Rgb,
  rayleighHeight: 8000,
  ozoneAbsorption: [0.65e-6, 1.881e-6, 0.085e-6] as Rgb,
  ozonePeak: 25_000,
  ozoneHalfWidth: 15_000,
};

// Koschmieder's constant: ln(1 / 0.02), the contrast threshold of the visibility's definition
const KOSCHMIEDER = 3.912;

/**
 * The environment the HGRP shading reflects and is ambient-lit by, in place of the authored
 * character cubemap (`_CharMaxCubemap`) and irradiance-volume probe, neither of which the export
 * carries (hgrp-shading-model §1.4 / §1.10). EnvironmentBakePass rebakes the IBL
 * cubemap and the probe's spherical harmonics whenever the effective source changes; nothing
 * is baked per frame.
 *
 * The source supplies the environment's SHAPE — which directions are bright, their color, what a
 * smooth surface reflects. Its level does not come from the image: the shading scales the whole
 * environment so the probe path's ambient intensity equals sceneSettings.ambientIntensity (the
 * authored scenes take that level from the scene's probe, which differs per scene and is unknown).
 */
export const sceneEnvironment = {
  source: 'hdri' as EnvironmentSource,
  // The decoded HDRI; until one is set the atmosphere stands in
  hdri: undefined as EquirectImage | undefined,
  // Rotation of the environment about the world up axis, degrees
  yaw: 0,
  atmosphere: paramDefaults(ATMOSPHERE_PARAMS),
  clouds: paramDefaults(CLOUD_PARAMS),
  // Whether the environment is drawn behind the scene (passes/SkyStage.ts) in place of
  // sceneSettings.clearColor
  background: false,
  // Whether the background shows the sky at the horizon all the way down, in place of the
  // environment's own ground: a set that ends in mid-air fades into haze past its edge
  endlessHorizon: false,
};

/** The source the bake should hold now: the HDRI once one is loaded, else the atmosphere. */
export function effectiveEnvironmentSource(): EnvironmentSource {
  return sceneEnvironment.source === 'hdri' && sceneEnvironment.hdri ? 'hdri' : 'procedural';
}

// struct Atmosphere: seven vec4s
export const ATMOSPHERE_FLOATS = 28;

/**
 * The key light the shading is calibrated for (lightIntensity 1, white): the sun 30° high on a
 * clear day. Outdoors the key light is the sunlight the atmosphere lets through divided by this
 * one's, so the calibrated picture holds under the reference sun, and a lower sun or a hazier
 * sky dims and colours the key light by the same air the sky is drawn from.
 */
export const KEY_LIGHT_REFERENCE = {
  atmosphere: paramDefaults(ATMOSPHERE_PARAMS),
  sunDirection: [0, Math.sin(Math.PI / 6), Math.cos(Math.PI / 6)] as Rgb,
};

/** An atmosphere as struct Atmosphere lays it out: kilometres and coefficients per km. */
export function packAtmosphere(
  p: AtmosphereParams,
  sunDirection: readonly [number, number, number],
  out: Float32Array = new Float32Array(ATMOSPHERE_FLOATS),
): Float32Array {
  const km = 1000;
  const rayleigh = EARTH.rayleighScattering;
  // The aerosols take what the visibility leaves of the extinction after the molecules' (at the
  // middle of the visible band, green)
  const mieExtinction = Math.max(KOSCHMIEDER / p.visibility - rayleigh[1], 0);
  const ozone = p.ozone ? EARTH.ozoneAbsorption : ([0, 0, 0] as Rgb);
  const length = Math.hypot(...sunDirection);
  const radius = ((p.sunDiameter / 2) * Math.PI) / 180;
  out.set(
    [
      EARTH.groundRadius / km,
      EARTH.topRadius / km,
      (EARTH.groundRadius + EARTH.observerHeight) / km,
      p.mieAnisotropy,
    ],
    0,
  );
  out.set([rayleigh[0] * km, rayleigh[1] * km, rayleigh[2] * km, -km / EARTH.rayleighHeight], 4);
  out.set([mieExtinction * p.aerosolAlbedo * km, mieExtinction * km, 0, -km / p.aerosolHeight], 8);
  out.set([ozone[0] * km, ozone[1] * km, ozone[2] * km, 0], 12);
  out.set([EARTH.ozonePeak / km, EARTH.ozoneHalfWidth / km, 0, 0], 16);
  out.set([...p.groundAlbedo, 0], 20);
  out.set(
    [
      sunDirection[0] / length,
      sunDirection[1] / length,
      sunDirection[2] / length,
      Math.cos(radius),
    ],
    24,
  );
  return out;
}

// struct CloudLayer: three vec4s
export const CLOUD_LAYER_FLOATS = 12;

// The share of the sky the layer's clouds cover (columns of optical depth above 1) against the
// shader's coverage term, measured on the GPU over a 256² grid of columns across the 40 km
// weather tile, averaged over stratus and cumulus. The coverage term only thresholds the noise,
// whose values crowd together, so the share rises from nothing to overcast within a narrow band
// of it; packCloudLayer inverts the curve, so the parameter means the share. A change of the
// noise or of shaders/lighting/clouds.wgsl's density needs the curve measured again.
const CLOUD_COVER_CURVE: readonly (readonly [cover: number, term: number])[] = [
  [0, 0.0625],
  [0.0375, 0.125],
  [0.285, 0.1875],
  [0.636, 0.25],
  [0.866, 0.3125],
  [0.961, 0.375],
  [0.99, 0.4375],
  [1, 0.53],
];

function cloudCoverageTerm(cover: number): number {
  if (cover <= 0) return 0;
  for (let i = 1; i < CLOUD_COVER_CURVE.length; i++) {
    const [c1, t1] = CLOUD_COVER_CURVE[i];
    if (cover <= c1) {
      const [c0, t0] = CLOUD_COVER_CURVE[i - 1];
      return t0 + ((cover - c0) / (c1 - c0)) * (t1 - t0);
    }
  }
  return CLOUD_COVER_CURVE[CLOUD_COVER_CURVE.length - 1][1];
}

/**
 * A cloud layer as struct CloudLayer lays it out, kilometres and coefficients per km, at
 * `time` seconds of the wind.
 */
export function packCloudLayer(
  p: CloudParams,
  time: number,
  out: Float32Array = new Float32Array(CLOUD_LAYER_FLOATS),
): Float32Array {
  const km = 1000;
  const heading = (p.windHeading * Math.PI) / 180;
  const coverage = p.enabled ? cloudCoverageTerm(p.coverage) : 0;
  out.set([p.base / km, (p.base + p.thickness) / km, coverage, p.extinction * km], 0);
  out.set(
    [p.type, (Math.sin(heading) * p.windSpeed) / km, (Math.cos(heading) * p.windSpeed) / km, time],
    4,
  );
  out.set([p.enabled ? p.coverage : 0, 0, 0, 0], 8);
  return out;
}
