import type { ParamSchema } from '@renderer/params/schema';

export const STATE_COLOR_PARAMS = {
  color: {
    type: 'color',
    default: [0.8, 0.8, 0.8],
    description: 'Surface color, linear',
  },
  glow: {
    type: 'color',
    default: [0.0, 0.0, 0.0],
    description: 'Light the surface gives off itself, linear, added to the lit color',
  },
} as const satisfies ParamSchema;

export const FLAME_VOLUME_PARAMS = {
  core_color: {
    type: 'color',
    default: [1.0, 0.6, 0.2],
    description: 'Light of the hottest gas, linear',
  },
  tip_color: {
    type: 'color',
    default: [0.8, 0.15, 0.02],
    description: 'Light of the cooling gas at the tip and the edge, linear',
  },
  base_color: {
    type: 'color',
    default: [0.1, 0.25, 1.0],
    description: 'Light of the soot-free shell at the base, linear',
  },
  level: {
    type: 'f32' as const,
    default: 3.0,
    description: 'Brightness of fully opaque flame',
    min: 0.0,
    max: 20.0,
  },
  opacity: {
    type: 'f32' as const,
    default: 8.0,
    description: 'Absorption per world unit of dense flame',
    min: 0.0,
    max: 100.0,
  },
  veil: {
    type: 'f32' as const,
    default: 0.4,
    description: 'How much the flame hides what is behind it: its emissivity as a radiator',
    min: 0.0,
    max: 1.0,
  },
  premix: {
    type: 'f32' as const,
    default: 0.5,
    description: 'How much of the base burns clean (blue) instead of sooty',
    min: 0.0,
    max: 1.0,
  },
  rise: {
    type: 'f32' as const,
    default: 2.0,
    description: 'Upward speed of the turbulence, in noise cells per second',
    min: 0.0,
    max: 20.0,
  },
  detail: {
    type: 'f32' as const,
    default: 4.0,
    description: 'Noise cells across the flame width',
    min: 0.5,
    max: 20.0,
  },
  seed: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Offset of the noise, so two flames differ',
    min: 0.0,
    max: 100.0,
  },
} as const satisfies ParamSchema;

export const PLUME_VOLUME_PARAMS = {
  light_color: {
    type: 'color',
    default: [1.0, 1.0, 1.0],
    description: 'Light falling on the plume, linear',
  },
  haze: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Light blocked per world unit at the source by what stays in the air',
    min: 0.0,
    max: 1000.0,
  },
  haze_albedo: {
    type: 'f32' as const,
    default: 0.5,
    description: 'Share of the light the haze blocks that it scatters',
    min: 0.0,
    max: 1.0,
  },
  fog: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Light blocked per world unit at the source by droplets',
    min: 0.0,
    max: 1000.0,
  },
  fog_albedo: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Share of the light the droplets block that they scatter',
    min: 0.0,
    max: 1.0,
  },
  clears: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Share of plume gas in the mixture below which the droplets are gone',
    min: 0.0,
    max: 1.0,
  },
  base: {
    type: 'f32' as const,
    default: 0.3,
    description: 'Width of the source over the width of the box',
    min: 0.0,
    max: 1.0,
  },
  rise: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Noise cells the billows climb per second',
    min: 0.0,
    max: 50.0,
  },
  detail: {
    type: 'f32' as const,
    default: 3.0,
    description: 'Noise cells across the box',
    min: 0.0,
    max: 20.0,
  },
  seed: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Offset of the noise, so two plumes differ',
    min: 0.0,
    max: 100.0,
  },
} as const satisfies ParamSchema;

export const CLEAR_MEDIUM_PARAMS = {
  absorption: {
    type: 'color',
    default: [0.45, 0.06, 0.03],
    description: 'Absorption per world unit of path, by color channel',
  },
  scatter_color: {
    type: 'color',
    default: [0.85, 0.92, 1.0],
    description: 'Color of the light scattered inside, linear',
  },
  sky_color: {
    type: 'color',
    default: [0.25, 0.3, 0.38],
    description: 'Light of the surroundings the surface mirrors, linear',
  },
  glow: {
    type: 'color',
    default: [0.0, 0.0, 0.0],
    description: 'Light the medium gives off itself, linear',
  },
  scatter: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Scattering per world unit of path: 0 is clear, high is milky',
    min: 0.0,
    max: 50.0,
  },
  f0: {
    type: 'f32' as const,
    default: 0.02,
    description: 'Reflectance head-on: ((n - 1) / (n + 1))^2',
    min: 0.0,
    max: 1.0,
  },
  ior: {
    type: 'f32' as const,
    default: 1.33,
    description: 'Index of refraction',
    min: 1.0,
    max: 3.0,
  },
  gloss: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Smoothness of the surface: 1 a liquid film, 0 frost',
    min: 0.0,
    max: 1.0,
  },
  ripple: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Slope of the ripples on upward faces',
    min: 0.0,
    max: 2.0,
  },
  ripple_scale: {
    type: 'f32' as const,
    default: 3.0,
    description: 'Ripples per world unit',
    min: 0.1,
    max: 50.0,
  },
  cracks: {
    type: 'f32' as const,
    default: 0.0,
    description: 'How strongly fracture sheets inside scatter light',
    min: 0.0,
    max: 10.0,
  },
  crack_scale: {
    type: 'f32' as const,
    default: 1.5,
    description: 'Fracture sheets per world unit',
    min: 0.1,
    max: 20.0,
  },
  seed: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Offset of the noise, so two blocks differ',
    min: 0.0,
    max: 100.0,
  },
} as const satisfies ParamSchema;
