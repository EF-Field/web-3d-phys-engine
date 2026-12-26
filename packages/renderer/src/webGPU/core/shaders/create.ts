import { shaderFragmentRegistry } from './registry';
import {
  CheckerboardShaderModule,
  CoordinateShaderModule,
  EmissiveShaderModule,
  FIRE_MATERIAL_DEFAULT_PARAMS,
  FireMaterialShaderModule,
  FlowInstancedShaderModule,
  IconInstancedShaderModule,
  GLTFInstancedShaderModule,
  GLTFMaterialShaderModule,
  PARTICLE_UNLIT_DEFAULT_PARAMS,
  ParticleUnlitShaderModule,
  PMX_MATERIAL_DEFAULT_PARAMS,
  PMXMaterialShaderModule,
  PulsewaveShaderModule,
  WATER_MATERIAL_DEFAULT_PARAMS,
  WaterMaterialShaderModule,
  CHECKERBOARD_PARAMS,
  STAR_PARAMS,
  TINT_PARAMS,
} from './types/material';
import { ShaderModule } from './types/shader';
import {
  PROCEDURAL_MATERIAL_STRUCT,
  PROCEDURAL_SHAPE_PARAMS,
  PROCEDURAL_SHAPES,
  type ProceduralShape,
  proceduralShaderId,
  proceduralShadowShaderId,
} from '../../../material/procedural';

/**
 * Create PMX Material Shader Module
 */
export function createPMXMaterialShaderModule(): PMXMaterialShaderModule {
  return {
    id: 'pmx_material_shader',
    name: 'PMX Material Shader',
    description: 'PMX model material shader with multi-texture support and PMX-specific features',
    type: 'render',
    fileName: 'materials/PMXMaterial.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/PMXMaterial.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/pmx_bindings.wgsl',
      'math/geometry.wgsl',
      'lighting/phong.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['pmx', 'full'],
      defines: {
        ENABLE_TOON_SHADING: false,
        ENABLE_NORMAL_MAPPING: true,
        // No environment-map bind group exists yet (PipelineManager only reserves one)
        ENABLE_ENVIRONMENT_MAPPING: false,
      },
      optimization: 'performance',
      debug: false,
    },
    runtimeParams: PMX_MATERIAL_DEFAULT_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'cw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['pmx', 'material', 'multi-texture', 'toon-shading'],
  };
}

/**
 * Create Water Material Shader Module
 */
export function createWaterMaterialShaderModule(): WaterMaterialShaderModule {
  return {
    id: 'water_material_shader',
    name: 'Water Material Shader',
    description: 'Animated water with wave effects and fresnel reflection',
    type: 'render',
    fileName: 'materials/WaterMaterial.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/WaterMaterial.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/water_bindings.wgsl',
      'math/noise.wgsl',
      'lighting/phong.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
      defines: {
        ENABLE_WAVE_ANIMATION: true,
        ENABLE_FRESNEL: true,
      },
      optimization: 'performance',
      debug: false,
    },
    runtimeParams: WATER_MATERIAL_DEFAULT_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['water', 'animation', 'fresnel', 'transparent'],
  };
}

/**
 * Create Fire Material Shader Module
 */
export function createFireMaterialShaderModule(): FireMaterialShaderModule {
  return {
    id: 'fire_material_shader',
    name: 'Fire Material Shader',
    description: 'Flickering fire with distortion and color gradients',
    type: 'render',
    fileName: 'materials/FireMaterial.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/FireMaterial.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/fire_bindings.wgsl',
      'math/color.wgsl',
      'math/noise.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
      defines: {
        ENABLE_FLICKER: true,
        ENABLE_DISTORTION: true,
      },
      optimization: 'performance',
      debug: false,
    },
    runtimeParams: FIRE_MATERIAL_DEFAULT_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['fire', 'animation', 'distortion', 'transparent'],
  };
}

export function createCheckerboardShaderModule(): CheckerboardShaderModule {
  return {
    id: 'checkerboard_shader',
    name: 'Checkerboard Shader',
    description: 'Checkerboard pattern shader',
    type: 'render',
    fileName: 'materials/Checkerboard.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Checkerboard.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/scene_shadow.wgsl',
    ],
    shadingFrame: true,
    compilationOptions: {
      vertexFormat: ['full'],
      defines: {
        ENABLE_CHECKERBOARD: true,
        ALPHA_MODE_OPAQUE: true,
      },
    },
    runtimeParams: CHECKERBOARD_PARAMS,
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['checkerboard', 'pattern', 'transparent'],
  };
}

/**
 * Create Coordinate Shader Module
 */
export function createCoordinateShaderModule(): CoordinateShaderModule {
  return {
    id: 'coordinate_shader',
    name: 'Coordinate Shader',
    description: 'Coordinate system visualization shader with color-coded axes',
    type: 'render',
    fileName: 'materials/Coordinate.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Coordinate.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['colored'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['coordinate', 'axes', 'debug', 'visualization'],
  };
}

/**
 * Create Emissive Shader Module
 */
export function createEmissiveShaderModule(): EmissiveShaderModule {
  return {
    id: 'emissive_shader',
    name: 'Emissive Shader',
    description: 'Emissive material with animated color cycling and pulsing effects',
    type: 'render',
    fileName: 'materials/Emissive.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Emissive.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
      'math/color.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['emissive', 'animation', 'pulsing', 'color-cycle'],
  };
}

export function createTintShaderModule(): ShaderModule {
  return {
    id: 'tint_shader',
    name: 'Tint Shader',
    description: 'Translucent unlit surface, denser at its silhouette, inflated along its normals',
    type: 'render',
    fileName: 'materials/Tint.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Tint.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: TINT_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['tint', 'transparent', 'unlit', 'debug'],
  };
}

export function createStarShaderModule(): ShaderModule {
  return {
    id: 'star_shader',
    name: 'Star Shader',
    description: 'Unlit ball of light: a white-hot core in a halo that fades at the silhouette',
    type: 'render',
    fileName: 'materials/Star.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Star.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: STAR_PARAMS,
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['star', 'transparent', 'unlit', 'emissive'],
  };
}

/**
 * Create Pulsewave Shader Module
 */
export function createPulsewaveShaderModule(): PulsewaveShaderModule {
  return {
    id: 'pulsewave_shader',
    name: 'Pulsewave Shader',
    description: 'Animated pulsewave effect with HSV color cycling and wave distortion',
    type: 'render',
    fileName: 'materials/Pulsewave.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Pulsewave.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/vertex_types.wgsl',
      'bindings/simple_bindings.wgsl',
      'math/color.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['pulsewave', 'animation', 'hsv', 'wave-distortion'],
  };
}

export function createDefaultShaderModule(): ShaderModule {
  return {
    id: 'default_shader',
    name: 'Default Shader',
    description: 'Default shader for fallback',
    type: 'render',
    fileName: 'materials/Default.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Default.wgsl') || '',
    includes: ['core/constants.wgsl'],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['default', 'fallback'],
  };
}

// The vertex input and expansion every particle shader shares (core/particle_expand.wgsl):
// the per-batch group-1 block is declared by particle_bindings, the camera `mvp` by the
// shader's own group-0/1 bindings fragment.
export const PARTICLE_VERTEX_INCLUDES = [
  'core/particle_instance.wgsl',
  'bindings/particle_bindings.wgsl',
  'core/particle_expand.wgsl',
] as const;

export function createParticleUnlitShaderModule(): ParticleUnlitShaderModule {
  return {
    id: 'particle_unlit_shader',
    name: 'Particle Unlit Shader',
    description: 'Unlit particle: texture-sheet texture x instance color, premultiplied output',
    type: 'render',
    fileName: 'materials/ParticleUnlit.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/ParticleUnlit.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'bindings/simple_bindings.wgsl',
      ...PARTICLE_VERTEX_INCLUDES,
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: PARTICLE_UNLIT_DEFAULT_PARAMS,
    // The particle stage owns the pipeline (depth read-only, blend from the material); this
    // block is descriptive only.
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['particle', 'unlit', 'transparent'],
  };
}

export function createGLTFMaterialShaderModule(): GLTFMaterialShaderModule {
  return {
    id: 'gltf_material_shader',
    name: 'GLTF Material Shader',
    description: 'GLTF model material shader with multi-texture support and GLTF-specific features',
    type: 'render',
    fileName: 'materials/Gltf.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/Gltf.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/gltf_types.wgsl',
      'core/gltf_morphing.wgsl',
      'core/gltf_skinning.wgsl',
      'bindings/gltf_bindings.wgsl',
      'bindings/gltf_skin_bindings.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/scene_shadow.wgsl',
      'lighting/default_lit.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['gltf', 'material', 'multi-texture'],
  };
}

export const GLTF_INSTANCED_SHADER_ID = 'gltf_instanced_shader';

export function createGLTFInstancedShaderModule(): GLTFInstancedShaderModule {
  return {
    id: GLTF_INSTANCED_SHADER_ID,
    name: 'GLTF Instanced Shader',
    description:
      'GLTF material per instance of an instance batch, with an optional atlas, shaded by the scene lighting',
    type: 'render',
    fileName: 'materials/GltfInstanced.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/GltfInstanced.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'math/quaternion.wgsl',
      'core/uniforms.wgsl',
      'core/gltf_types.wgsl',
      'bindings/gltf_bindings.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'core/surroundings_types.wgsl',
      'bindings/surroundings_bindings.wgsl',
      'core/irradiance_volume_types.wgsl',
      'bindings/irradiance_volume_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/scene_shadow.wgsl',
      'lighting/default_lit.wgsl',
      'lighting/surroundings.wgsl',
      'lighting/irradiance_volume.wgsl',
      'core/unity_uv.wgsl',
      'core/post_exposure.wgsl',
    ],
    compilationOptions: {
      vertexFormat: ['gltf'],
    },
    runtimeParams: {},
    // The instance stage owns the pipeline; this block is descriptive only.
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['gltf', 'material', 'instanced'],
  };
}

export const FLOW_INSTANCED_SHADER_ID = 'flow_instanced_shader';

export function createFlowInstancedShaderModule(): FlowInstancedShaderModule {
  return {
    id: FLOW_INSTANCED_SHADER_ID,
    name: 'Flow Instanced Shader',
    description: 'Unlit alpha-blended surface with layers travelling along V, per instance',
    type: 'render',
    fileName: 'materials/FlowInstanced.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/FlowInstanced.wgsl') || '',
    includes: ['core/constants.wgsl', 'core/uniforms.wgsl', 'core/gltf_types.wgsl'],
    compilationOptions: {
      vertexFormat: ['gltf'],
    },
    runtimeParams: {},
    // The instance stage owns the pipeline; this block is descriptive only.
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'back',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['material', 'instanced', 'unlit', 'transparent'],
  };
}

export const ICON_INSTANCED_SHADER_ID = 'icon_instanced_shader';

export function createIconInstancedShaderModule(): IconInstancedShaderModule {
  return {
    id: ICON_INSTANCED_SHADER_ID,
    name: 'Icon Instanced Shader',
    description: 'An atlas icon on a rounded plate, facing the camera or lying flat, per instance',
    type: 'render',
    fileName: 'materials/IconInstanced.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/IconInstanced.wgsl') || '',
    includes: ['core/constants.wgsl', 'core/uniforms.wgsl', 'core/gltf_types.wgsl'],
    compilationOptions: {
      vertexFormat: ['gltf'],
    },
    runtimeParams: {},
    // The instance stage owns the pipeline; this block is descriptive only.
    renderState: {
      blendMode: 'alpha-blend',
      depthTest: true,
      depthWrite: false,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['material', 'instanced', 'unlit', 'transparent'],
  };
}

/** A procedural material's instanced draw (material/procedural.ts), one module per shape. */
export function createProceduralInstancedShaderModule(shape: ProceduralShape): ShaderModule {
  return {
    id: proceduralShaderId(shape),
    name: `Procedural Instanced Shader (${shape})`,
    description: 'A seeded procedural shape per instance, shaded by the scene lighting',
    type: 'render',
    fileName: 'materials/ProceduralInstanced.wgsl',
    sourceCode: shaderFragmentRegistry.get('materials/ProceduralInstanced.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'math/quaternion.wgsl',
      'math/noise.wgsl',
      'core/uniforms.wgsl',
      'core/gltf_types.wgsl',
      'core/procedural_types.wgsl',
      'bindings/procedural_bindings.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/scene_shadow.wgsl',
      'lighting/default_lit.wgsl',
      'procedural/common.wgsl',
      `procedural/shapes/${shape}.wgsl`,
    ],
    compilationOptions: { vertexFormat: ['gltf'] },
    runtimeParams: {},
    paramStructs: { [PROCEDURAL_MATERIAL_STRUCT]: PROCEDURAL_SHAPE_PARAMS[shape] },
    // The instance stage owns the pipeline; this block is descriptive only.
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'none',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['material', 'instanced', 'procedural'],
  };
}

/** The scene shadow's caster of a procedural material's shape (passes/SceneShadowPass). */
export function createProceduralShadowShaderModule(shape: ProceduralShape): ShaderModule {
  return {
    id: proceduralShadowShaderId(shape),
    name: `Scene Shadow Procedural Caster (${shape})`,
    description: "A procedural shape's outline cut out of the scene shadow",
    type: 'render',
    fileName: 'passes/scene_shadow_procedural.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/scene_shadow_procedural.wgsl') || '',
    includes: [
      'math/noise.wgsl',
      'core/gltf_types.wgsl',
      'core/procedural_types.wgsl',
      'procedural/common.wgsl',
      `procedural/shapes/${shape}.wgsl`,
    ],
    compilationOptions: { vertexFormat: ['gltf'] },
    paramStructs: { [PROCEDURAL_MATERIAL_STRUCT]: PROCEDURAL_SHAPE_PARAMS[shape] },
  };
}

// Every fixed shader module the renderer knows about. Registering is this list; compilation
// happens on first use (ShaderManager.ensureCompiled), so a module nothing draws is never
// compiled. Adding a shader = one .wgsl file under shaders/ (auto-registered by the fragment
// registry glob) + one factory entry here. A material family's shaders are not listed: the
// family supplies them (MaterialFamily.shaderModules / deriveShaderModule).
export function createComputeShaderModule(
  id: string,
  fileName: string,
  includes: string[],
  description: string,
): ShaderModule {
  return {
    id,
    name: id,
    description,
    type: 'compute',
    fileName,
    sourceCode: shaderFragmentRegistry.get(fileName) || '',
    includes,
    compilationOptions: { vertexFormat: [] },
  };
}

export const CLOTH_SIMULATE_SHADER = 'cloth_simulate';
export const PALETTE_PATCH_SHADER = 'palette_patch';

export function createClothSimulateShaderModule(): ShaderModule {
  return createComputeShaderModule(
    CLOTH_SIMULATE_SHADER,
    'compute/cloth_simulate.wgsl',
    [
      'core/cloth_types.wgsl',
      'core/collider_types.wgsl',
      'bindings/cloth_simulate_bindings.wgsl',
      'math/quaternion.wgsl',
      'math/collision.wgsl',
      'math/noise.wgsl',
    ],
    "Bone cloth: steps one character's chains per workgroup",
  );
}

export function createPalettePatchShaderModule(): ShaderModule {
  return createComputeShaderModule(
    PALETTE_PATCH_SHADER,
    'compute/palette_patch.wgsl',
    ['core/palette_patch_types.wgsl', 'bindings/palette_patch_bindings.wgsl'],
    "Writes simulated joints into a skin's joint palette",
  );
}

export const INSTANCE_CULL_SHADER = 'instance_cull';

export function createInstanceCullShaderModule(): ShaderModule {
  return createComputeShaderModule(
    INSTANCE_CULL_SHADER,
    'compute/instance_cull.wgsl',
    ['core/instance_cull_types.wgsl', 'bindings/instance_cull_bindings.wgsl'],
    "Culls a set's static instances against one view into indirect draws",
  );
}

export const SKY_SHADER_ID = 'sky_shader';

export function createSkyShaderModule(): ShaderModule {
  return {
    id: SKY_SHADER_ID,
    name: 'Sky',
    description: 'The baked environment drawn behind the scene, as the shading reads it',
    type: 'render',
    fileName: 'passes/sky.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/sky.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'core/atmosphere_types.wgsl',
      'lighting/atmosphere.wgsl',
      'core/sky_types.wgsl',
      'bindings/sky_bindings.wgsl',
      'core/fullscreen.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export const ATMOSPHERE_LUTS_SHADER = 'atmosphere_luts';

export function createAtmosphereLUTsShaderModule(): ShaderModule {
  return createComputeShaderModule(
    ATMOSPHERE_LUTS_SHADER,
    'compute/atmosphere_luts.wgsl',
    [
      'core/constants.wgsl',
      'core/atmosphere_types.wgsl',
      'lighting/atmosphere.wgsl',
      'bindings/atmosphere_lut_bindings.wgsl',
      'lighting/atmosphere_scattering.wgsl',
    ],
    "The physical atmosphere's transmittance, multiple-scattering and sky-view tables",
  );
}

export const AERIAL_PERSPECTIVE_VOLUME_SHADER = 'aerial_perspective_volume';

export function createAerialPerspectiveVolumeShaderModule(): ShaderModule {
  return createComputeShaderModule(
    AERIAL_PERSPECTIVE_VOLUME_SHADER,
    'compute/aerial_perspective.wgsl',
    [
      'core/constants.wgsl',
      'core/atmosphere_types.wgsl',
      'core/aerial_perspective_types.wgsl',
      'lighting/atmosphere.wgsl',
      'bindings/aerial_perspective_volume_bindings.wgsl',
      'lighting/atmosphere_scattering.wgsl',
      'core/fullscreen.wgsl',
    ],
    "The air's in-scattering and transmittance over the camera's view, per froxel",
  );
}

export const CLOUD_NOISE_SHADER = 'cloud_noise';

export function createCloudNoiseShaderModule(): ShaderModule {
  return createComputeShaderModule(
    CLOUD_NOISE_SHADER,
    'compute/cloud_noise.wgsl',
    ['math/tileable_noise.wgsl', 'math/scalar.wgsl', 'bindings/cloud_noise_bindings.wgsl'],
    "The cloud layer's tiling noise textures, filled once",
  );
}

export const EXPOSURE_METER_SHADER = 'exposure_meter';

export function createExposureMeterShaderModule(): ShaderModule {
  return createComputeShaderModule(
    EXPOSURE_METER_SHADER,
    'compute/exposure_meter.wgsl',
    ['math/color.wgsl', 'core/exposure_meter_types.wgsl', 'bindings/exposure_meter_bindings.wgsl'],
    "The scene's luminance in stops, which the auto exposure meters",
  );
}

export const CLOUDS_SHADER = 'clouds';

export function createCloudsShaderModule(): ShaderModule {
  return createComputeShaderModule(
    CLOUDS_SHADER,
    'compute/clouds.wgsl',
    [
      'core/constants.wgsl',
      'core/atmosphere_types.wgsl',
      'core/cloud_types.wgsl',
      'math/scalar.wgsl',
      'lighting/atmosphere.wgsl',
      'bindings/cloud_bindings.wgsl',
      'lighting/atmosphere_scattering.wgsl',
      'lighting/scattering_phase.wgsl',
      'lighting/cloud_scattering.wgsl',
      'lighting/clouds.wgsl',
      'core/fullscreen.wgsl',
    ],
    'The cloud layer over the camera view, marched and accumulated over frames',
  );
}

export const FIELD_MEDIUM_VOLUME_SHADER = 'field_medium_volume';

export function createFieldMediumVolumeShaderModule(): ShaderModule {
  return createComputeShaderModule(
    FIELD_MEDIUM_VOLUME_SHADER,
    'compute/field_medium_volume.wgsl',
    ['core/field_medium_types.wgsl', 'bindings/field_medium_volume_bindings.wgsl'],
    "A field medium's cells as the texture its march filters",
  );
}

export const FIELD_MEDIUM_LIGHT_SHADER = 'field_medium_light';

export function createFieldMediumLightShaderModule(): ShaderModule {
  return createComputeShaderModule(
    FIELD_MEDIUM_LIGHT_SHADER,
    'compute/field_medium_light.wgsl',
    ['core/field_medium_types.wgsl', 'bindings/field_medium_light_bindings.wgsl'],
    'How deep each cell of a field medium lies in its matter, toward the light and the sky',
  );
}

export const FIELD_MEDIUM_COMPOSITE_SHADER = 'field_medium_composite';

export function createFieldMediumCompositeShaderModule(): ShaderModule {
  return {
    id: FIELD_MEDIUM_COMPOSITE_SHADER,
    name: 'Field medium composite',
    description: "A field medium's march laid over the scene",
    type: 'render',
    fileName: 'passes/field_medium_composite.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/field_medium_composite.wgsl') || '',
    includes: ['core/fullscreen.wgsl', 'bindings/field_medium_composite_bindings.wgsl'],
    compilationOptions: { vertexFormat: [] },
  };
}

export const DEPTH_OF_FIELD_SHADER = 'depth_of_field';

export function createDepthOfFieldShaderModule(): ShaderModule {
  return {
    id: DEPTH_OF_FIELD_SHADER,
    name: 'Depth of field',
    description: 'What lies off the focus of the lens, blurred over its circle of confusion',
    type: 'render',
    fileName: 'passes/depth_of_field.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/depth_of_field.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/fullscreen.wgsl',
      'core/depth_of_field_types.wgsl',
      'bindings/depth_of_field_bindings.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export const SCREEN_COVER_SHADER = 'screen_cover';

export function createScreenCoverShaderModule(): ShaderModule {
  return {
    id: SCREEN_COVER_SHADER,
    name: 'Screen cover',
    description: 'A fade and black bars over the finished picture',
    type: 'render',
    fileName: 'passes/screen_cover.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/screen_cover.wgsl') || '',
    includes: [
      'core/fullscreen.wgsl',
      'core/screen_cover_types.wgsl',
      'bindings/screen_cover_bindings.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export const FIELD_MEDIUM_SHADER = 'field_medium';

export function createFieldMediumShaderModule(): ShaderModule {
  return {
    id: FIELD_MEDIUM_SHADER,
    name: 'Field medium',
    description: "Matter suspended in a field simulation's cells and the air around, marched",
    type: 'render',
    fileName: 'passes/field_medium.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/field_medium.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/scene_shadow.wgsl',
      'core/field_medium_types.wgsl',
      'bindings/field_medium_bindings.wgsl',
      'core/fullscreen.wgsl',
      'lighting/scattering_phase.wgsl',
      'lighting/cloud_scattering.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export const AERIAL_PERSPECTIVE_SHADER = 'aerial_perspective';

export function createAerialPerspectiveShaderModule(): ShaderModule {
  return {
    id: AERIAL_PERSPECTIVE_SHADER,
    name: 'Aerial perspective',
    description: 'The air between the camera and the opaque scene, over the scene',
    type: 'render',
    fileName: 'passes/aerial_perspective.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/aerial_perspective.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      'lighting/scene_light.wgsl',
      'core/atmosphere_types.wgsl',
      'core/aerial_perspective_types.wgsl',
      'bindings/aerial_perspective_bindings.wgsl',
      'core/fullscreen.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export const ENVIRONMENT_BAKE_SHADER = 'environment_bake';

export function createEnvironmentBakeShaderModule(): ShaderModule {
  return {
    id: ENVIRONMENT_BAKE_SHADER,
    name: 'Environment bake',
    description: 'The environment source into the IBL cubemap and the probe harmonics',
    type: 'render',
    fileName: 'passes/environment_bake.wgsl',
    sourceCode: shaderFragmentRegistry.get('passes/environment_bake.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/atmosphere_types.wgsl',
      'lighting/atmosphere.wgsl',
      'bindings/environment_bake_bindings.wgsl',
    ],
    compilationOptions: { vertexFormat: [] },
  };
}

export function createShaderModules(): ShaderModule[] {
  return [
    createDefaultShaderModule(),
    createCheckerboardShaderModule(),
    createCoordinateShaderModule(),
    createEmissiveShaderModule(),
    createTintShaderModule(),
    createStarShaderModule(),
    createPulsewaveShaderModule(),
    createPMXMaterialShaderModule(),
    createWaterMaterialShaderModule(),
    createFireMaterialShaderModule(),
    createGLTFMaterialShaderModule(),
    createGLTFInstancedShaderModule(),
    createFlowInstancedShaderModule(),
    createIconInstancedShaderModule(),
    ...PROCEDURAL_SHAPES.map(createProceduralInstancedShaderModule),
    ...PROCEDURAL_SHAPES.map(createProceduralShadowShaderModule),
    createParticleUnlitShaderModule(),
    createClothSimulateShaderModule(),
    createPalettePatchShaderModule(),
    createInstanceCullShaderModule(),
    createSkyShaderModule(),
    createAtmosphereLUTsShaderModule(),
    createAerialPerspectiveVolumeShaderModule(),
    createCloudNoiseShaderModule(),
    createExposureMeterShaderModule(),
    createCloudsShaderModule(),
    createAerialPerspectiveShaderModule(),
    createFieldMediumShaderModule(),
    createFieldMediumVolumeShaderModule(),
    createFieldMediumLightShaderModule(),
    createFieldMediumCompositeShaderModule(),
    createDepthOfFieldShaderModule(),
    createScreenCoverShaderModule(),
    createEnvironmentBakeShaderModule(),
  ];
}
