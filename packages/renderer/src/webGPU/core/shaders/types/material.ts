import { VertexFormat } from '../../../../geometry';
import type { ParamSchema } from '../../../../params/schema';
import { ShaderModule, ShaderParamDefinition } from './shader';

/**
 * PMX Material Shader Module Definition
 */
export interface PMXMaterialShaderModule extends ShaderModule {
  id: 'pmx_material_shader';
  name: 'PMX Material Shader';
  description: 'PMX model material shader with multi-texture support and PMX-specific features';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: {
      ENABLE_TOON_SHADING?: boolean;
      ENABLE_NORMAL_MAPPING?: boolean;
      ENABLE_ENVIRONMENT_MAPPING?: boolean;
    };
    optimization?: 'performance';
    debug?: boolean;
  };
  runtimeParams: {
    toonShading: ShaderParamDefinition;
    normalMapping: ShaderParamDefinition;
    environmentMapping: ShaderParamDefinition;
  };
  renderState: {
    blendMode: 'alpha-blend';
    depthTest: true;
    depthWrite: true;
    cullMode: 'back';
    frontFace: 'cw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * Default parameter definitions for PMX Material
 */
export const PMX_MATERIAL_DEFAULT_PARAMS = {
  toonShading: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Enable toon shading effect',
    min: 0.0,
    max: 1.0,
    step: 1.0,
  },
  normalMapping: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Enable normal mapping',
    min: 0.0,
    max: 1.0,
    step: 1.0,
  },
  environmentMapping: {
    type: 'f32' as const,
    default: 0.0,
    description: 'Enable environment mapping',
    min: 0.0,
    max: 1.0,
    step: 1.0,
  },
};

/**
 * Water Material Shader Module Definition
 */
export interface WaterMaterialShaderModule extends ShaderModule {
  id: 'water_material_shader';
  name: 'Water Material Shader';
  description: 'Animated water with wave effects and fresnel reflection';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: {
      ENABLE_WAVE_ANIMATION?: boolean;
      ENABLE_FRESNEL?: boolean;
    };
    optimization?: 'performance';
    debug?: boolean;
  };
  runtimeParams: {
    waveFrequency: ShaderParamDefinition;
    waveSpeed: ShaderParamDefinition;
    waveAmplitude: ShaderParamDefinition;
    fresnelPower: ShaderParamDefinition;
    waterOpacity: ShaderParamDefinition;
  };
  renderState: {
    blendMode: 'alpha-blend';
    depthTest: true;
    depthWrite: false;
    cullMode: 'none';
    frontFace: 'ccw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * Fire Material Shader Module Definition
 */
export interface FireMaterialShaderModule extends ShaderModule {
  id: 'fire_material_shader';
  name: 'Fire Material Shader';
  description: 'Flickering fire with distortion and color gradients';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: {
      ENABLE_FLICKER?: boolean;
      ENABLE_DISTORTION?: boolean;
    };
    optimization?: 'performance';
    debug?: boolean;
  };
  runtimeParams: {
    flickerSpeed: ShaderParamDefinition;
    flickerIntensity: ShaderParamDefinition;
    distortionStrength: ShaderParamDefinition;
    fireOpacity: ShaderParamDefinition;
  };
  renderState: {
    blendMode: 'alpha-blend';
    depthTest: true;
    depthWrite: false;
    cullMode: 'none';
    frontFace: 'ccw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * Default parameter definitions for Water Material
 */
export const WATER_MATERIAL_DEFAULT_PARAMS = {
  waveFrequency: {
    type: 'f32' as const,
    default: 0.1,
    description: 'Frequency of wave animation',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
  waveSpeed: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Speed of wave animation',
    min: 0.0,
    max: 5.0,
    step: 0.1,
  },
  waveAmplitude: {
    type: 'f32' as const,
    default: 0.1,
    description: 'Amplitude of wave animation',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
  fresnelPower: {
    type: 'f32' as const,
    default: 2.0,
    description: 'Power of fresnel effect',
    min: 0.1,
    max: 10.0,
    step: 0.1,
  },
  waterOpacity: {
    type: 'f32' as const,
    default: 0.8,
    description: 'Opacity of water surface',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
};

/**
 * Default parameter definitions for Fire Material
 */
export const FIRE_MATERIAL_DEFAULT_PARAMS = {
  flickerSpeed: {
    type: 'f32' as const,
    default: 5.0,
    description: 'Speed of flickering animation',
    min: 0.0,
    max: 20.0,
    step: 0.1,
  },
  flickerIntensity: {
    type: 'f32' as const,
    default: 0.1,
    description: 'Intensity of flickering distortion',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
  distortionStrength: {
    type: 'f32' as const,
    default: 0.1,
    description: 'Strength of UV distortion',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
  fireOpacity: {
    type: 'f32' as const,
    default: 0.9,
    description: 'Opacity of fire effect',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
};

/**
 * The checkerboard's parameters: a floor of two-colour cells that fades into the backdrop.
 * Ranges are what a user interface offers.
 */
export const CHECKERBOARD_PARAMS = {
  cellSize: {
    type: 'f32',
    default: 1.0,
    description: 'Checker cell size, in world units',
    min: 0.5,
    max: 20.0,
    step: 0.5,
  },
  offset: {
    type: 'vec2',
    default: [0.0, 0.0],
    description: 'World xz where a cell corner lies, in world units',
  },
  colorA: {
    type: 'color',
    default: [1.0, 1.0, 1.0],
    description: 'Color of one cell parity, linear',
  },
  colorB: {
    type: 'color',
    default: [0.5, 0.5, 0.5],
    description: 'Color of the other cell parity, linear; equal to colorA for a plain floor',
  },
  fadeColor: {
    type: 'color',
    default: [0.0, 0.0, 0.0],
    description: 'What the floor fades into toward its rim (the backdrop color), linear',
  },
  fadeStart: {
    type: 'f32',
    default: 1.0e6,
    description: 'Distance from the camera target where the fade begins, in world units',
    min: 0.0,
    max: 100.0,
    step: 1.0,
  },
  fadeEnd: {
    type: 'f32',
    default: 2.0e6,
    description: 'Distance from that point where the floor is fully the fade color',
    min: 0.0,
    max: 200.0,
    step: 1.0,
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

/**
 * Checkerboard Shader Module Definition
 */
export interface CheckerboardShaderModule extends ShaderModule {
  id: 'checkerboard_shader';
  name: 'Checkerboard Shader';
  description: 'Checkerboard pattern shader';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: {
      ENABLE_CHECKERBOARD?: boolean;
      ALPHA_MODE_OPAQUE?: boolean;
    };
  };
  runtimeParams: typeof CHECKERBOARD_PARAMS;
  renderState: {
    blendMode: 'replace';
    depthTest: true;
    depthWrite: true;
    cullMode: 'back';
  };
}

/**
 * Coordinate Shader Module Definition
 */
export interface CoordinateShaderModule extends ShaderModule {
  id: 'coordinate_shader';
  name: 'Coordinate Shader';
  description: 'Coordinate system visualization shader with color-coded axes';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
  runtimeParams: Record<string, never>;
  renderState: {
    blendMode: 'replace';
    depthTest: true;
    depthWrite: true;
    cullMode: 'none';
    frontFace: 'ccw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * Emissive Shader Module Definition
 */
export interface EmissiveShaderModule extends ShaderModule {
  id: 'emissive_shader';
  name: 'Emissive Shader';
  description: 'Emissive material with animated color cycling and pulsing effects';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
  runtimeParams: Record<string, never>;
  renderState: {
    blendMode: 'replace';
    depthTest: true;
    depthWrite: true;
    cullMode: 'back';
    frontFace: 'ccw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * Pulsewave Shader Module Definition
 */
export interface PulsewaveShaderModule extends ShaderModule {
  id: 'pulsewave_shader';
  name: 'Pulsewave Shader';
  description: 'Animated pulsewave effect with HSV color cycling and wave distortion';
  type: 'render';
  sourceCode: string;
  includes: string[];
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
  runtimeParams: Record<string, never>;
  renderState: {
    blendMode: 'replace';
    depthTest: true;
    depthWrite: true;
    cullMode: 'back';
    frontFace: 'ccw';
    sampleCount: 1;
  };
  version: string;
  author: string;
  tags: string[];
}

/**
 * GLTF Material Shader Module Definition
 */
export interface GLTFMaterialShaderModule extends ShaderModule {
  id: 'gltf_material_shader';
  name: 'GLTF Material Shader';
  description: 'GLTF model material shader with multi-texture support and GLTF-specific features';
  type: 'render';
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
}

/**
 * The GLTF material shader's instanced draw (InstanceBatch)
 */
export interface GLTFInstancedShaderModule extends ShaderModule {
  id: 'gltf_instanced_shader';
  type: 'render';
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
}

/**
 * A flow material's instanced draw (InstanceBatch, material/flow.ts)
 */
export interface FlowInstancedShaderModule extends ShaderModule {
  id: 'flow_instanced_shader';
  type: 'render';
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
}

/**
 * An icon material's instanced draw (InstanceBatch, material/icon.ts)
 */
export interface IconInstancedShaderModule extends ShaderModule {
  id: 'icon_instanced_shader';
  type: 'render';
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
}

export const PARTICLE_UNLIT_DEFAULT_PARAMS = {
  intensity: {
    type: 'f32' as const,
    default: 1.0,
    description: 'Color multiplier (HDR: above 1 feeds the bloom)',
    min: 0.0,
    max: 20.0,
    step: 0.1,
  },
  additive: {
    type: 'f32' as const,
    default: 0.0,
    description:
      '0 = alpha-blended, 1 = additive (the written alpha under the premultiplied blend)',
    min: 0.0,
    max: 1.0,
    step: 0.01,
  },
  frameBlending: {
    type: 'f32' as const,
    default: 0.0,
    description: '1 cross-fades texture-sheet frames (Unity animBlend), 0 snaps to the frame',
    min: 0.0,
    max: 1.0,
    step: 1.0,
  },
};

/**
 * Unlit particle shader (materials/ParticleUnlit.wgsl): the regular-family material of a
 * ParticleBatch, drawn by the particle stage rather than through the mesh pipelines.
 */
export interface ParticleUnlitShaderModule extends ShaderModule {
  id: 'particle_unlit_shader';
  type: 'render';
  runtimeParams: typeof PARTICLE_UNLIT_DEFAULT_PARAMS;
}
