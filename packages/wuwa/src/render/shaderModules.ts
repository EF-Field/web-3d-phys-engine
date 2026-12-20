import type { ShaderModule } from '@renderer/webGPU/core/shaders/types/shader';
import { WUWA_SHADER_VARIANTS, type WuwaShaderVariant, wuwaShaderId } from './material/descriptor';
import {
  WUWA_FACE_SHADOW_BINDINGS_FRAGMENT,
  WUWA_FACE_SHADOWED_FRAGMENT,
  WUWA_MATERIAL_BINDINGS_FRAGMENT,
  WUWA_OUTLINE_BINDINGS_FRAGMENT,
  WUWA_PARAMS_FRAGMENT,
  WUWA_STENCIL_BINDINGS_FRAGMENT,
  wuwaShaderFile,
  wuwaVariantFragment,
} from './shaders/fragments';

// The family's shader modules: one per main-pass variant and the outline hull's. Every module is
// fixed (the catalog lists them); none is compiled until a pipeline first asks for it.

export const WUWA_OUTLINE_SHADER_ID = 'wuwa_outline_shader';
// The bangs passes (WuwaBangsPasses): the HET stamp, the FS stamp, the face under the FS shadow
export const WUWA_STENCIL_SHADER_ID = 'wuwa_stencil_shader';
export const WUWA_FACE_SHADOW_SHADER_ID = 'wuwa_face_shadow_shader';
export const WUWA_FACE_SHADOWED_SHADER_ID = 'wuwa_face_shadowed_shader';

const PASS_SHADER_IDS = [
  WUWA_OUTLINE_SHADER_ID,
  WUWA_STENCIL_SHADER_ID,
  WUWA_FACE_SHADOW_SHADER_ID,
  WUWA_FACE_SHADOWED_SHADER_ID,
];

const VARIANT_MAIN: Record<WuwaShaderVariant, { fileName: string; description: string }> = {
  common: {
    fileName: 'materials/WuwaCommon.wgsl',
    description: 'Wuwa MSM_ToonCommon (cloth, body)',
  },
  common_v2: {
    fileName: 'materials/WuwaCommonV2.wgsl',
    description: 'Wuwa M_CharV2_Com MSM_ToonCommon (region table PBR)',
  },
  hair: { fileName: 'materials/WuwaCommon.wgsl', description: 'Wuwa MSM_ToonHair' },
  hair_v2: {
    fileName: 'materials/WuwaHairV2.wgsl',
    description: 'Wuwa M_CharV2_Com MSM_ToonHair (highlight bands)',
  },
  face: { fileName: 'materials/WuwaFace.wgsl', description: 'Wuwa MSM_ToonFace (SDF face shadow)' },
  eye: { fileName: 'materials/WuwaEye.wgsl', description: 'Wuwa M_Char_Eye' },
  glass: { fileName: 'materials/WuwaGlass.wgsl', description: 'Wuwa translucent glass' },
};

// What every module is made of: the renderer's structs, skinning and morphing, the family's
// generated params, and the renderer's shading frame (group 3)
const SHARED_INCLUDES = [
  'core/constants.wgsl',
  'core/uniforms.wgsl',
  'core/gltf_types.wgsl',
  'core/gltf_morphing.wgsl',
  'core/gltf_skinning.wgsl',
  'math/color.wgsl',
  WUWA_PARAMS_FRAGMENT,
  'bindings/shading_frame_bindings.wgsl',
  'lighting/scene_light.wgsl',
];

const RENDER_STATE = {
  blendMode: 'replace',
  depthTest: true,
  depthWrite: true,
  cullMode: 'back',
  frontFace: 'ccw',
  sampleCount: 1,
} as const;

function variantModule(variant: WuwaShaderVariant): ShaderModule {
  const main = VARIANT_MAIN[variant];
  return {
    id: wuwaShaderId(variant),
    name: `Wuwa ${variant} shader`,
    description: main.description,
    type: 'render',
    fileName: main.fileName,
    sourceCode: wuwaShaderFile(main.fileName) ?? '',
    includes: [
      ...SHARED_INCLUDES,
      WUWA_MATERIAL_BINDINGS_FRAGMENT,
      wuwaVariantFragment(variant),
      'lighting/character_shadow.wgsl',
      'lighting/wuwa_toon.wgsl',
      'lighting/wuwa_region.wgsl',
      'lighting/wuwa_rim.wgsl',
      'lighting/wuwa_pbr.wgsl',
      'lighting/wuwa_fur.wgsl',
      'lighting/wuwa_fur_relief.wgsl',
      'lighting/wuwa_through.wgsl',
      'lighting/wuwa_layers.wgsl',
      'lighting/wuwa_stocking.wgsl',
      'lighting/wuwa_starry_sky.wgsl',
      'core/wuwa_fur_extrusion.wgsl',
      'core/wuwa_vertex.wgsl',
    ],
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    renderState: RENDER_STATE,
    tags: ['wuwa', 'toon', 'character', variant],
  };
}

function outlineModule(): ShaderModule {
  return {
    id: WUWA_OUTLINE_SHADER_ID,
    name: 'Wuwa outline shader',
    description: 'Wuwa M_CharacterOutline inverted hull',
    type: 'render',
    fileName: 'passes/wuwa_outline.wgsl',
    sourceCode: wuwaShaderFile('passes/wuwa_outline.wgsl') ?? '',
    includes: [...SHARED_INCLUDES, WUWA_OUTLINE_BINDINGS_FRAGMENT],
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    renderState: { ...RENDER_STATE, cullMode: 'front' },
    tags: ['wuwa', 'outline'],
  };
}

function stencilModule(): ShaderModule {
  return {
    id: WUWA_STENCIL_SHADER_ID,
    name: 'Wuwa stencil shader',
    description: 'Wuwa M_WriteStencil (HET) stamp',
    type: 'render',
    fileName: 'passes/wuwa_stencil.wgsl',
    sourceCode: wuwaShaderFile('passes/wuwa_stencil.wgsl') ?? '',
    includes: [
      ...SHARED_INCLUDES,
      WUWA_STENCIL_BINDINGS_FRAGMENT,
      'core/wuwa_fur_none.wgsl',
      'core/wuwa_vertex.wgsl',
    ],
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    renderState: { ...RENDER_STATE, depthWrite: false },
    tags: ['wuwa', 'stencil'],
  };
}

function faceShadowModule(): ShaderModule {
  return {
    id: WUWA_FACE_SHADOW_SHADER_ID,
    name: 'Wuwa face shadow shader',
    description: 'Wuwa M_FaceShadowMesh (FS) stamp',
    type: 'render',
    fileName: 'passes/wuwa_face_shadow.wgsl',
    sourceCode: wuwaShaderFile('passes/wuwa_face_shadow.wgsl') ?? '',
    includes: [...SHARED_INCLUDES, WUWA_FACE_SHADOW_BINDINGS_FRAGMENT],
    compilationOptions: { vertexFormat: ['full'] },
    runtimeParams: {},
    renderState: { ...RENDER_STATE, depthWrite: false },
    tags: ['wuwa', 'faceShadow'],
  };
}

// The face variant with WUWA_FACE_SHADOWED on
function faceShadowedModule(): ShaderModule {
  const face = variantModule('face');
  return {
    ...face,
    id: WUWA_FACE_SHADOWED_SHADER_ID,
    name: 'Wuwa face shadowed shader',
    description: 'Wuwa MSM_ToonFace under the bangs shadow (FS)',
    includes: (face.includes ?? []).map((path) =>
      path === wuwaVariantFragment('face') ? WUWA_FACE_SHADOWED_FRAGMENT : path,
    ),
    tags: [...(face.tags ?? []), 'faceShadow'],
  };
}

export function wuwaShaderModules(): ShaderModule[] {
  return [
    ...WUWA_SHADER_VARIANTS.map(variantModule),
    outlineModule(),
    stencilModule(),
    faceShadowModule(),
    faceShadowedModule(),
  ];
}

export function isWuwaShaderId(id: string): boolean {
  return PASS_SHADER_IDS.includes(id) || WUWA_SHADER_VARIANTS.some((v) => wuwaShaderId(v) === id);
}
