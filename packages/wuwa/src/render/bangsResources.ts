import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { persistent } from '@renderer/webGPU/core/resourceGraph';
import {
  WUWA_HET_TEXTURE_SLOT,
  wuwaFaceShadowParamsWgsl,
  wuwaStencilParamsWgsl,
} from './material/bangs';

// The group 2 of the bangs passes (WuwaBangsPasses) and the WGSL that declares it, one table
// each. The hair-through and the face under the bangs' shadow draw with the main pass's group.

const STENCIL_LAYOUT_ID = 'wuwaStencilBindGroupLayout';
const FACE_SHADOW_LAYOUT_ID = 'wuwaFaceShadowBindGroupLayout';

// The HET stamp: its params block, the _HET mask and the mask's sampler
export const WUWA_STENCIL_BINDINGS = { params: 0, mask: 1, sampler: 2 } as const;
// The FS stamp: its params block, read by the vertex stage
export const WUWA_FACE_SHADOW_BINDINGS = { params: 0 } as const;

/** The HET stamp's texture, as WuwaMaterialBinder.ensurePassBindGroup binds it. */
export const WUWA_STENCIL_TEXTURES = [
  {
    slot: WUWA_HET_TEXTURE_SLOT,
    binding: WUWA_STENCIL_BINDINGS.mask,
    samplerBinding: WUWA_STENCIL_BINDINGS.sampler,
    // An unbound mask stamps the whole part; use_mask is then 0 anyway
    unset: 'gltf_default_white',
  },
] as const;

export function wuwaStencilBindGroupLayout(bindGroupManager: BindGroupManager): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(STENCIL_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(persistent(STENCIL_LAYOUT_ID), {
      label: STENCIL_LAYOUT_ID,
      entries: [
        {
          binding: WUWA_STENCIL_BINDINGS.params,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: WUWA_STENCIL_BINDINGS.mask,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
        {
          binding: WUWA_STENCIL_BINDINGS.sampler,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
      ],
    })
  );
}

export function wuwaFaceShadowBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(FACE_SHADOW_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(persistent(FACE_SHADOW_LAYOUT_ID), {
      label: FACE_SHADOW_LAYOUT_ID,
      entries: [
        {
          binding: WUWA_FACE_SHADOW_BINDINGS.params,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    })
  );
}

/** The HET stamp's group 2 (generated/wuwa_stencil_bindings.wgsl). */
export function wuwaStencilBindingsWgsl(): string {
  const b = WUWA_STENCIL_BINDINGS;
  return [
    '// Generated from render/bangsResources.ts: do not edit',
    wuwaStencilParamsWgsl(),
    `@group(2) @binding(${b.params}) var<uniform> wuwa_stencil: WuwaStencilParams;`,
    `@group(2) @binding(${b.mask}) var het_mask_tex: texture_2d<f32>;`,
    `@group(2) @binding(${b.sampler}) var het_mask_sampler: sampler;`,
    '',
  ].join('\n');
}

/** The FS stamp's group 2 (generated/wuwa_face_shadow_bindings.wgsl). */
export function wuwaFaceShadowBindingsWgsl(): string {
  return [
    '// Generated from render/bangsResources.ts: do not edit',
    wuwaFaceShadowParamsWgsl(),
    `@group(2) @binding(${WUWA_FACE_SHADOW_BINDINGS.params}) var<uniform> wuwa_face_shadow: WuwaFaceShadowParams;`,
    '',
  ].join('\n');
}
