import {
  HGRP_MATERIAL_PARAMS_LAYOUT,
  HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
  hgrpDebugViewFragment,
  hgrpGroup2BindingsFragment,
  hgrpOffStubFragment,
  hgrpParamsLayoutForVariant,
  HGRPParticleStream,
  hgrpParticleShaderForId,
  hgrpParticleStreamsFragment,
  hgrpPermutation,
  hgrpPermutationForShaderId,
  HGRPPermutation,
  HGRPPermutationShaderId,
  hgrpPermutationSuffix,
  HGRPShaderVariant,
  hgrpSplitShaderId,
  hgrpSubsystem,
  hgrpSubsystemIncludes,
  HGRPSubsystemId,
  hgrpVariantForShaderId,
  isHGRPShaderId,
} from './material';
import { PARTICLE_VERTEX_INCLUDES } from '@renderer/webGPU/core/shaders/create';
import { hgrpShaderFile } from './shaders/fragments';
import { VertexFormat } from '@renderer/geometry';
import { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';

// ---------------------------------------------------------------------------------------
// HGRP: modules derived from a permutation id
// ---------------------------------------------------------------------------------------
//
// An HGRP material's customShaderId names its permutation (render/material/permutation.ts):
// `hgrp_skin_shader+ramp+shadowLut+normal`. The pass shaders that shade a material through
// its own group-2 bind group (depth pre-draw, brow-through) carry the same suffix.
// None of these modules is listed in the catalog — createDerivedShaderModule builds one when
// ShaderManager first meets its id, so exactly the permutations the scene uses get compiled.
// The includes select, per static subsystem, its hook fragment or its generated off-stub, and
// the generated group-2 fragment declares only the enabled subsystems' textures.

const HGRP_VARIANT_MAIN: Record<HGRPShaderVariant, { fileName: string; description: string }> = {
  CharacterNPR: {
    fileName: 'materials/HGRPNpr.wgsl',
    description: 'HGRP CharacterNPR material shader (cloth / general)',
  },
  CharacterNPR_Skin: {
    fileName: 'materials/HGRPSkin.wgsl',
    description: 'HGRP CharacterNPR_Skin material shader (face + body)',
  },
  CharacterNPR_Hair: {
    fileName: 'materials/HGRPHair.wgsl',
    description: 'HGRP CharacterNPR_Hair material shader',
  },
  CharacterNPR_Eye: {
    fileName: 'materials/HGRPEye.wgsl',
    description: 'HGRP CharacterNPR_Eye material shader (brow + iris)',
  },
  CharacterNPR_VFX: {
    fileName: 'materials/HGRPVfx.wgsl',
    description: 'HGRP CharacterNPR_VFX material shader (character effect layers)',
  },
  CharacterNPR_OverlayShadow: {
    fileName: 'materials/HGRPOverlayShadow.wgsl',
    description: 'HGRP CharacterNPR_OverlayShadow material shader (multiply shadow shells)',
  },
  VFXBaseV2: {
    fileName: 'materials/HGRPVfxBase.wgsl',
    description:
      'HGRP Effect/VFXBaseV2 material shader (general effect: trails, sheets, particles)',
  },
  VFXIce: {
    fileName: 'materials/HGRPVfxIce.wgsl',
    description: 'HGRP Effect/VFXIce material shader (unlit ice crystals)',
  },
  VFXRefract: {
    fileName: 'materials/HGRPVfxRefract.wgsl',
    description: 'HGRP Effect/VFXRefract material shader (screen refraction, distortion phase)',
  },
  VFXRadialBlur: {
    fileName: 'materials/HGRPVfxRadialBlur.wgsl',
    description: 'HGRP Effect/VFXRadialBlur material shader (zoom blur, distortion phase)',
  },
  VFXDitherAlpha: {
    fileName: 'materials/HGRPVfxDitherAlpha.wgsl',
    description: 'HGRP/Effect/VFXDitherAlpha (dithered alpha cut, Default Lit or emissive)',
  },
  VFXDitherAlphaNoLighting: {
    fileName: 'materials/HGRPVfxDitherAlphaNoLighting.wgsl',
    description: 'HGRP/Effect/VFXDitherAlphaNoLighting (dithered alpha cut, unlit color)',
  },
  LitEffect: {
    fileName: 'materials/HGRPLitEffect.wgsl',
    description: 'HGRP/LitEffect (metallic-roughness surface under Default Lit, emission)',
  },
  VFXAdvance: {
    fileName: 'materials/HGRPVfxAdvance.wgsl',
    description: 'HGRP Effect/VFXAdvance material shader (entity effect overlays on a mesh)',
  },
  VFXCaptureMesh: {
    fileName: 'materials/HGRPVfxAdvance.wgsl',
    description: 'HGRP Effect/VFXCaptureMesh (afterimage ghosts, on the VFXAdvance core)',
  },
  VFXWater: {
    fileName: 'materials/HGRPVfxWater.wgsl',
    description: 'HGRP/Effect/VFXWater (premultiplied transparent surface, its own forward light)',
  },
  VFXWaterRefract: {
    fileName: 'materials/HGRPVfxWaterRefract.wgsl',
    description: 'HGRP/Effect/VFXWaterRefract (refractive transparent water surface, distortion phase)',
  },
  VFXDecal: {
    fileName: 'materials/HGRPVfxDecal.wgsl',
    description: 'HGRP/Effect/VFXDecal (box projector over the scene depth)',
  },
  VFXCharacterOutline: {
    fileName: 'materials/HGRPVfxCharacterOutline.wgsl',
    description: 'HGRP/Effect/VFXCharacterOutline (tinted inverted hull of an entity VFX overlay)',
  },
  VFXCharacterGrowing: {
    fileName: 'materials/HGRPVfxCharacterGrowing.wgsl',
    description: 'HGRP/Effect/VFXCharacterGrowing (lit band at an entity VFX cut-off plane)',
  },
  FogSimple: {
    fileName: 'materials/HGRPFogSimple.wgsl',
    description: 'HGRP/FogSimple (unlit fog cards, distance / height / soft fades)',
  },
  VFXSmoke_SixWay: {
    fileName: 'materials/HGRPVfxSmokeSixWay.wgsl',
    description: 'HGRP/Effect/VFXSmoke_SixWay (smoke lit through six-way lightmaps)',
  },
  VFXFakeVolumeFog: {
    fileName: 'materials/HGRPVfxFakeVolumeFog.wgsl',
    description: 'HGRP/Effect/VFXFakeVolumeFog (box fog by the view ray length inside it)',
  },
  Leaf: {
    fileName: 'materials/HGRPLeaf.wgsl',
    description: 'HGRP/Foliage/Leaf (alpha-tested leaves under the two-sided foliage model)',
  },
};

// The depth pre-draw of one variant: one source, a module per variant since a pass shader binds
// its variant's group 2
function depthPrepassOf<V extends HGRPShaderVariant>(variant: V, id: string) {
  return {
    id,
    variant,
    fileName: 'passes/hgrp_depth_prepass.wgsl',
    name: `HGRP ${variant} Depth Prepass Shader`,
    description: `HGRP ${variant} depth-only pre-draw with the material's own discards`,
    shading: true,
    tags: ['hgrp', 'prepass'],
  };
}

// Pass shaders built on a material permutation, over the shared vertex stage. `shading`:
// include the NPR core and the subsystem hooks.
export const HGRP_PASS_SHADERS = {
  furPrepass: {
    id: 'hgrp_fur_prepass_shader',
    variant: 'CharacterNPR',
    fileName: 'passes/hgrp_fur_prepass.wgsl',
    name: 'HGRP Fur Prepass Shader',
    description: 'HGRP opaque fur strand coverage (dithered depth-only pre-draw)',
    shading: true,
    tags: ['hgrp', 'fur', 'prepass'],
  },
  furShells: {
    id: 'hgrp_fur_shells_shader',
    variant: 'CharacterNPR',
    fileName: 'materials/HGRPFurShells.wgsl',
    name: 'HGRP Fur Shells Shader',
    description: 'HGRP transparent fur shells, their slow lighting evaluated per vertex',
    shading: true,
    tags: ['hgrp', 'fur', 'npr'],
  },
  depthPrepass: depthPrepassOf('CharacterNPR', 'hgrp_npr_depth_prepass_shader'),
  skinDepthPrepass: depthPrepassOf('CharacterNPR_Skin', 'hgrp_skin_depth_prepass_shader'),
  hairDepthPrepass: depthPrepassOf('CharacterNPR_Hair', 'hgrp_hair_depth_prepass_shader'),
  eyeDepthPrepass: depthPrepassOf('CharacterNPR_Eye', 'hgrp_eye_depth_prepass_shader'),
  hairUnderBrow: {
    id: 'hgrp_hair_under_brow_shader',
    variant: 'CharacterNPR_Hair',
    fileName: 'passes/hgrp_hair_under_brow.wgsl',
    name: 'HGRP Hair Under Brow Shader',
    description: 'HGRP hair strands inside the brow cut-out (hair shading, stencil yield)',
    shading: true,
    tags: ['hgrp', 'hair', 'brow', 'npr'],
  },
} as const satisfies Record<
  string,
  {
    id: string;
    variant: HGRPShaderVariant;
    fileName: string;
    name: string;
    description: string;
    shading: boolean;
    tags: readonly string[];
  }
>;

export type HGRPPassShader = keyof typeof HGRP_PASS_SHADERS;

const DEPTH_PREPASS_BY_VARIANT: Partial<Record<HGRPShaderVariant, HGRPPassShader>> = {
  CharacterNPR: 'depthPrepass',
  CharacterNPR_Skin: 'skinDepthPrepass',
  CharacterNPR_Hair: 'hairDepthPrepass',
  CharacterNPR_Eye: 'eyeDepthPrepass',
};

// Shader id of a pass shader specialized for one material's permutation.
export function hgrpPassShaderId(pass: HGRPPassShader, permutation: HGRPPermutation): string {
  const spec = HGRP_PASS_SHADERS[pass];
  if (permutation.variant !== spec.variant) {
    throw new Error(
      `HGRP ${pass} pass shades ${spec.variant} materials, got ${permutation.variant}`,
    );
  }
  return spec.id + hgrpPermutationSuffix(permutation.enabled);
}

// Shader id of the depth pre-draw of one material's permutation.
export function hgrpDepthPrepassShaderId(permutation: HGRPPermutation): string {
  const pass = DEPTH_PREPASS_BY_VARIANT[permutation.variant];
  if (!pass) {
    throw new Error(`HGRP ${permutation.variant} has no depth prepass shader`);
  }
  return hgrpPassShaderId(pass, permutation);
}

// The CharacterNPR family shares one shading core; the VFX variant shares only the vertex
// stage, bringing its own uniform block and bindings (no ramp, no rim, no _BaseMap).
function hgrpNprFamilyIncludes(
  permutation: HGRPPermutation,
  options: { vertex: boolean; shading: boolean; vertexLit?: boolean },
): string[] {
  return [
    'core/constants.wgsl',
    'core/uniforms.wgsl',
    'core/unity_uv.wgsl',
    'core/gltf_types.wgsl',
    hgrpParamsLayoutForVariant(permutation.variant).fragmentPath,
    'core/gltf_morphing.wgsl',
    'core/gltf_skinning.wgsl',
    'core/hgrp_transform.wgsl',
    'math/color.wgsl',
    'bindings/hgrp_bindings.wgsl',
    'bindings/shading_frame_bindings.wgsl',
    hgrpGroup2BindingsFragment(permutation),
    ...(options.vertex ? ['core/hgrp_vertex.wgsl', 'core/hgrp_npr_vertex.wgsl'] : []),
    // The vertex-lit shells bring an entry of their own, with the lighting among its varyings
    ...(options.vertex && !options.vertexLit ? ['core/hgrp_npr_vertex_main.wgsl'] : []),
    ...(options.shading
      ? [
          ...hgrpSubsystemIncludes(permutation),
          'lighting/scene_light.wgsl',
          'lighting/hgrp_lighting.wgsl',
          'lighting/hgrp_weather.wgsl',
          'lighting/character_shadow.wgsl',
          'lighting/hgrp_punctual.wgsl',
          'lighting/hgrp_npr.wgsl',
          ...(permutation.variant === 'CharacterNPR'
            ? [
                options.vertexLit
                  ? 'lighting/hgrp_vertex_light.wgsl'
                  : 'lighting/hgrp_fragment_light.wgsl',
                'lighting/hgrp_npr_surface.wgsl',
              ]
            : []),
          ...(permutation.variant === 'CharacterNPR_Eye' ? ['lighting/hgrp_eye_shading.wgsl'] : []),
          ...(permutation.variant === 'CharacterNPR_Hair'
            ? ['lighting/hgrp_hair_shading.wgsl']
            : []),
          'core/hgrp_debug.wgsl',
          hgrpDebugViewFragment(permutation),
        ]
      : []),
  ];
}

// VFXBaseV2 shares the effect helpers and, on a mesh, the HGRP vertex stage, under its own
// entry; its keywords are subsystem hooks like the character shaders'. On a particle system
// the vertex entry expands the particle instead and builds TEXCOORD0/1 from the renderer's
// vertex streams (render/material/particle.ts); the fragment stage is the same.
//
// The vertex entries of the effect variants: on a mesh renderer and on a particle system. The
// distortion shaders share one pair, each material file defining the hgrp_effect_vertex they
// call; VFXDecal's pair builds its box from the model matrix or the particle, each defining
// where the decal's custom-data scrolls come from (hgrp_vfxdecal_custom). `shared` is a variant's
// own core fragment, included ahead of either entry: its varyings and the helpers both build
// them with (core/hgrp_vfxdecal.wgsl). The lit
// shaders that push their vertices (VFXWater, VFXDitherAlpha) share one pair, each
// defining hgrp_lit_effect_vertex_offset; VFXIce and the entity VFX overlay shaders
// (VFXCharacterOutline / Growing) have no particle path. `lit` marks the shaders lit by the GGX (Trowbridge-Reitz) models: the
// GBuffer ones shade through the Default Lit model (lighting/default_lit.wgsl), VFXWater
// and Leaf (the two-sided foliage model) through their own over the same lobe; all share one
// varyings struct
// (core/hgrp_lit_effect.wgsl). `'varyings'` takes that struct without the lighting: an unlit
// shader on the lit-effect vertex entries (VFXDitherAlphaNoLighting). `'environment'` takes only
// the key light and the baked environment (VFXSmoke_SixWay lights its own way).
const HGRP_EFFECT_VERTEX_ENTRIES: Partial<
  Record<
    HGRPShaderVariant,
    {
      mesh: string;
      particle?: string;
      shared?: string;
      lit?: true | 'varyings' | 'environment';
    }
  >
> = {
  CharacterNPR_VFX: {
    mesh: 'core/hgrp_vfx_mesh_vertex.wgsl',
    particle: 'core/hgrp_vfx_particle_vertex.wgsl',
  },
  VFXBaseV2: {
    mesh: 'core/hgrp_vfxbase_mesh_vertex.wgsl',
    particle: 'core/hgrp_vfxbase_particle_vertex.wgsl',
    lit: 'environment',
  },
  VFXIce: {
    mesh: 'core/hgrp_vfxice_mesh_vertex.wgsl',
    particle: 'core/hgrp_vfxice_particle_vertex.wgsl',
  },
  FogSimple: { mesh: 'core/hgrp_fogsimple_mesh_vertex.wgsl' },
  VFXFakeVolumeFog: { mesh: 'core/hgrp_vfxfakevolumefog_mesh_vertex.wgsl' },
  VFXSmoke_SixWay: {
    mesh: 'core/hgrp_vfxsmokesixway_mesh_vertex.wgsl',
    particle: 'core/hgrp_vfxsmokesixway_particle_vertex.wgsl',
    lit: 'environment',
  },
  VFXRefract: {
    mesh: 'core/hgrp_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_effect_particle_vertex.wgsl',
  },
  VFXRadialBlur: {
    mesh: 'core/hgrp_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_effect_particle_vertex.wgsl',
  },
  VFXDitherAlpha: {
    mesh: 'core/hgrp_offset_lit_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_offset_lit_effect_particle_vertex.wgsl',
    lit: true,
  },
  VFXDitherAlphaNoLighting: {
    mesh: 'core/hgrp_offset_lit_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_offset_lit_effect_particle_vertex.wgsl',
    lit: 'varyings',
  },
  LitEffect: {
    mesh: 'core/hgrp_liteffect_mesh_vertex.wgsl',
    particle: 'core/hgrp_lit_effect_particle_vertex.wgsl',
    lit: true,
  },
  VFXWater: {
    mesh: 'core/hgrp_offset_lit_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_offset_lit_effect_particle_vertex.wgsl',
    lit: true,
  },
  VFXWaterRefract: {
    mesh: 'core/hgrp_offset_lit_effect_mesh_vertex.wgsl',
    particle: 'core/hgrp_offset_lit_effect_particle_vertex.wgsl',
    lit: true,
  },
  VFXCharacterOutline: { mesh: 'core/hgrp_vfxcharacteroutline_mesh_vertex.wgsl' },
  VFXCharacterGrowing: { mesh: 'core/hgrp_vfxcharactergrowing_mesh_vertex.wgsl' },
  VFXDecal: {
    mesh: 'core/hgrp_vfxdecal_mesh_vertex.wgsl',
    particle: 'core/hgrp_vfxdecal_particle_vertex.wgsl',
    shared: 'core/hgrp_vfxdecal.wgsl',
  },
  Leaf: { mesh: 'core/hgrp_lit_effect_mesh_vertex.wgsl', lit: true },
};

function hgrpVfxBaseIncludes(
  permutation: HGRPPermutation,
  particleStreams?: readonly HGRPParticleStream[],
): string[] {
  const entries = HGRP_EFFECT_VERTEX_ENTRIES[permutation.variant];
  if (!entries || (particleStreams && !entries.particle)) {
    throw new Error(`HGRP ${permutation.variant}: no effect vertex entry for this renderer`);
  }
  const lit =
    entries.lit === true
      ? [
          'core/hgrp_lit_effect.wgsl',
          'lighting/scene_light.wgsl',
          'lighting/scene_shadow.wgsl',
          'lighting/default_lit.wgsl',
        ]
      : entries.lit === 'varyings'
        ? ['core/hgrp_lit_effect.wgsl']
        : entries.lit === 'environment'
          ? ['lighting/scene_light.wgsl']
          : [];
  const vertex = particleStreams
    ? [...PARTICLE_VERTEX_INCLUDES, hgrpParticleStreamsFragment(particleStreams), entries.particle!]
    : [
        'core/gltf_skinning.wgsl',
        'core/hgrp_transform.wgsl',
        'core/hgrp_vertex.wgsl',
        entries.mesh,
      ];
  return [
    'core/constants.wgsl',
    'core/uniforms.wgsl',
    'core/unity_uv.wgsl',
    'core/gltf_types.wgsl',
    hgrpParamsLayoutForVariant(permutation.variant).fragmentPath,
    // Declares the morph-target storage type hgrp_bindings binds in group 1
    'core/gltf_morphing.wgsl',
    'bindings/hgrp_bindings.wgsl',
    'bindings/shading_frame_bindings.wgsl',
    hgrpGroup2BindingsFragment(permutation),
    ...lit,
    ...(entries.shared ? [entries.shared] : []),
    ...vertex,
    'core/post_exposure.wgsl',
    'core/hgrp_vfx_common.wgsl',
    ...hgrpSubsystemIncludes(permutation),
    'core/hgrp_debug.wgsl',
    hgrpDebugViewFragment(permutation),
  ];
}

// VFXAdvance draws on a mesh only (the host character's, for an entity effect overlay): the
// HGRP vertex stage under its own entry, the effect helpers and its keyword hooks.
function hgrpVfxAdvanceIncludes(permutation: HGRPPermutation): string[] {
  return [
    'core/constants.wgsl',
    'core/uniforms.wgsl',
    'core/unity_uv.wgsl',
    'core/gltf_types.wgsl',
    hgrpParamsLayoutForVariant(permutation.variant).fragmentPath,
    'core/gltf_morphing.wgsl',
    'core/gltf_skinning.wgsl',
    'bindings/hgrp_bindings.wgsl',
    'bindings/shading_frame_bindings.wgsl',
    hgrpGroup2BindingsFragment(permutation),
    'core/hgrp_vertex.wgsl',
    'core/post_exposure.wgsl',
    'core/hgrp_vfx_common.wgsl',
    ...hgrpSubsystemIncludes(permutation),
    'core/hgrp_debug.wgsl',
    hgrpDebugViewFragment(permutation),
  ];
}

// The overlay-shadow shells are unlit multiply layers: the shared vertex stage, their own
// uniform block and one mask — no lighting core, no hooks.
function hgrpOverlayShadowIncludes(permutation: HGRPPermutation): string[] {
  return [
    'core/constants.wgsl',
    'core/uniforms.wgsl',
    'core/unity_uv.wgsl',
    'core/gltf_types.wgsl',
    hgrpParamsLayoutForVariant(permutation.variant).fragmentPath,
    'core/gltf_morphing.wgsl',
    'core/gltf_skinning.wgsl',
    'bindings/hgrp_bindings.wgsl',
    'bindings/shading_frame_bindings.wgsl',
    hgrpGroup2BindingsFragment(permutation),
    'core/hgrp_vertex.wgsl',
    'core/hgrp_vertex_main.wgsl',
    'core/hgrp_debug.wgsl',
    hgrpDebugViewFragment(permutation),
  ];
}

function hgrpMaterialIncludes(permutation: HGRPPermutation): string[] {
  switch (permutation.variant) {
    case 'CharacterNPR_OverlayShadow':
      return hgrpOverlayShadowIncludes(permutation);
    case 'VFXBaseV2':
    case 'VFXIce':
    case 'VFXRefract':
    case 'VFXRadialBlur':
    case 'CharacterNPR_VFX':
    case 'VFXDitherAlpha':
    case 'VFXDitherAlphaNoLighting':
    case 'LitEffect':
    case 'VFXWater':
    case 'VFXWaterRefract':
    case 'VFXCharacterOutline':
    case 'VFXCharacterGrowing':
    case 'VFXDecal':
    case 'FogSimple':
    case 'VFXFakeVolumeFog':
    case 'VFXSmoke_SixWay':
    case 'Leaf':
      return hgrpVfxBaseIncludes(permutation);
    case 'VFXAdvance':
    case 'VFXCaptureMesh':
      return hgrpVfxAdvanceIncludes(permutation);
    default:
      return hgrpNprFamilyIncludes(permutation, { vertex: true, shading: true });
  }
}

const HGRP_RENDER_STATE = {
  blendMode: 'replace',
  depthTest: true,
  depthWrite: true,
  cullMode: 'back',
  frontFace: 'ccw',
  sampleCount: 1,
} as const;

/**
 * HGRP Material Shader Module Definition (one module per CharacterNPR variant)
 */
export interface HGRPMaterialShaderModule extends ShaderModule {
  id: HGRPPermutationShaderId;
  type: 'render';
  compilationOptions: {
    vertexFormat: VertexFormat[];
    defines?: Record<string, never>;
  };
}

function createHGRPMaterialShaderModule(shaderId: string): HGRPMaterialShaderModule {
  const permutation = hgrpPermutationForShaderId(shaderId);
  const main = HGRP_VARIANT_MAIN[permutation.variant];
  return {
    id: shaderId as HGRPPermutationShaderId,
    name: `HGRP ${permutation.variant} Shader`,
    description: main.description,
    type: 'render',
    fileName: main.fileName,
    sourceCode: hgrpShaderFile(main.fileName) || '',
    includes: hgrpMaterialIncludes(permutation),
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    renderState: HGRP_RENDER_STATE,
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['hgrp', 'npr', 'character', permutation.variant, ...permutation.enabled],
  };
}

function hgrpNprParticleIncludes(
  permutation: HGRPPermutation,
  streams: readonly HGRPParticleStream[],
): string[] {
  return [
    ...hgrpNprFamilyIncludes(permutation, { vertex: false, shading: true }),
    ...PARTICLE_VERTEX_INCLUDES,
    hgrpParticleStreamsFragment(streams),
    'core/hgrp_npr_particle_vertex.wgsl',
  ];
}

function createHGRPParticleShaderModule(
  id: string,
  permutation: HGRPPermutation,
  streams: readonly HGRPParticleStream[],
): ShaderModule {
  const main = HGRP_VARIANT_MAIN[permutation.variant];
  const includes =
    permutation.variant === 'CharacterNPR'
      ? hgrpNprParticleIncludes(permutation, streams)
      : hgrpVfxBaseIncludes(permutation, streams);
  return {
    id,
    name: `HGRP ${permutation.variant} Particle Shader`,
    description: `${main.description}, particle vertex stage`,
    type: 'render',
    fileName: main.fileName,
    sourceCode: hgrpShaderFile(main.fileName) || '',
    includes,
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    // The particle stage owns its pipelines and render state; this block is descriptive only.
    renderState: HGRP_RENDER_STATE,
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['hgrp', 'particle', permutation.variant, ...permutation.enabled],
  };
}

function createHGRPPassShaderModule(
  pass: HGRPPassShader,
  enabled: readonly HGRPSubsystemId[],
): ShaderModule {
  const spec = HGRP_PASS_SHADERS[pass];
  const permutation = hgrpPermutation(spec.variant, enabled);
  return {
    id: hgrpPassShaderId(pass, permutation),
    name: spec.name,
    description: spec.description,
    type: 'render',
    fileName: spec.fileName,
    sourceCode: hgrpShaderFile(spec.fileName) || '',
    includes: hgrpNprFamilyIncludes(permutation, {
      vertex: true,
      shading: spec.shading,
      vertexLit: pass === 'furShells',
    }),
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    // The pass stages own their pipelines and render state; this block is descriptive only.
    renderState: HGRP_RENDER_STATE,
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: [...spec.tags, ...enabled],
  };
}

// The outline shader is shared by every HGRP variant and permutation (its pipeline is
// pass-private — front-face culling is not expressible in the semantic pipeline key — and its
// private group 2 reads the shared uniform block). The character dissolve is the one subsystem
// that shapes it: a dissolving material's hull is drawn by a second module that binds the
// dissolve noise and carries the hook, the other by one that carries its off-stub.
export const HGRP_OUTLINE_SHADER_ID = 'hgrp_outline_shader';
export const HGRP_OUTLINE_DISSOLVE_SHADER_ID = 'hgrp_outline_dissolve_shader';

export function createHGRPOutlineShaderModule(dissolve = false): ShaderModule {
  const characterDissolve = hgrpSubsystem('characterDissolve');
  return {
    id: dissolve ? HGRP_OUTLINE_DISSOLVE_SHADER_ID : HGRP_OUTLINE_SHADER_ID,
    name: 'HGRP Outline Shader',
    description: 'HGRP inverted-hull outline (world-constant width, lit base color)',
    type: 'render',
    fileName: 'passes/hgrp_outline.wgsl',
    sourceCode: hgrpShaderFile('passes/hgrp_outline.wgsl') || '',
    includes: [
      'core/uniforms.wgsl',
      'core/unity_uv.wgsl',
      'core/gltf_types.wgsl',
      HGRP_MATERIAL_PARAMS_LAYOUT.fragmentPath,
      'core/gltf_morphing.wgsl',
      'core/gltf_skinning.wgsl',
      'core/hgrp_transform.wgsl',
      'math/color.wgsl',
      'lighting/scene_light.wgsl',
      'lighting/hgrp_lighting.wgsl',
      ...(dissolve
        ? ['passes/hgrp_outline_dissolve_bindings.wgsl', characterDissolve.wgsl!.include]
        : [hgrpOffStubFragment(characterDissolve.id)]),
    ],
    compilationOptions: {
      vertexFormat: ['full'],
    },
    runtimeParams: {},
    renderState: {
      blendMode: 'replace',
      depthTest: true,
      depthWrite: true,
      cullMode: 'front',
      frontFace: 'ccw',
      sampleCount: 1,
    },
    version: '1.0.0',
    author: 'WebGPU 3D Physics Engine',
    tags: ['hgrp', 'outline', 'npr', ...(dissolve ? ['characterDissolve'] : [])],
  };
}

// The HGRP modules every scene may draw with, registered with the renderer's catalog
export function hgrpShaderModules(): ShaderModule[] {
  return [createHGRPOutlineShaderModule(), createHGRPOutlineShaderModule(true)];
}

function createHGRPTransparentDepthOnlyShaderModule(): ShaderModule {
  const permutation: HGRPPermutation = { variant: 'VFXFakeVolumeFog', enabled: [] };
  return {
    id: HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID,
    name: 'HGRP VFXTransparentDepthOnly Shader',
    description: 'HGRP/Effect/VFXTransparentDepthOnly (depth-only pre-draw, writeMask = 0)',
    type: 'render',
    fileName: 'materials/HGRPVfxTransparentDepthOnly.wgsl',
    sourceCode: hgrpShaderFile('materials/HGRPVfxTransparentDepthOnly.wgsl') || '',
    includes: [
      'core/constants.wgsl',
      'core/uniforms.wgsl',
      'core/gltf_types.wgsl',
      hgrpParamsLayoutForVariant(permutation.variant).fragmentPath,
      'core/gltf_morphing.wgsl',
      'core/gltf_skinning.wgsl',
      'bindings/hgrp_bindings.wgsl',
      'bindings/shading_frame_bindings.wgsl',
      hgrpGroup2BindingsFragment(permutation),
      'core/hgrp_vertex.wgsl',
      'core/hgrp_vertex_main.wgsl',
    ],
    compilationOptions: { vertexFormat: ['full'] },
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
    tags: ['hgrp', 'vfx', 'depthOnly'],
  };
}

// A module for an id the catalog does not list, or undefined if it is not an HGRP id. HGRP ids
// carry their permutation; a malformed HGRP id throws (a typo must not become a silent miss).
export function deriveHGRPShaderModule(id: string): ShaderModule | undefined {
  if (!isHGRPShaderId(id)) {
    return undefined;
  }
  if (id === HGRP_TRANSPARENT_DEPTH_ONLY_SHADER_ID) {
    return createHGRPTransparentDepthOnlyShaderModule();
  }
  const particle = hgrpParticleShaderForId(id);
  if (particle) {
    return createHGRPParticleShaderModule(id, particle.permutation, particle.streams);
  }
  const { base, enabled } = hgrpSplitShaderId(id);
  if (hgrpVariantForShaderId(base)) {
    return createHGRPMaterialShaderModule(id);
  }
  const pass = passOfShaderBase(base);
  return pass ? createHGRPPassShaderModule(pass, enabled) : undefined;
}

function passOfShaderBase(base: string): HGRPPassShader | undefined {
  return (Object.keys(HGRP_PASS_SHADERS) as HGRPPassShader[]).find(
    (key) => HGRP_PASS_SHADERS[key].id === base,
  );
}

/** The permutation whose group 2 a material or pass shader binds. */
export function hgrpPermutationOfShader(id: string): HGRPPermutation {
  const { base, enabled } = hgrpSplitShaderId(id);
  const pass = passOfShaderBase(base);
  return pass
    ? hgrpPermutation(HGRP_PASS_SHADERS[pass].variant, enabled)
    : hgrpPermutationForShaderId(id);
}
