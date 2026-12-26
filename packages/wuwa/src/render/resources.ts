import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { persistent } from '@renderer/webGPU/core/resourceGraph';
import type { FamilyDefaultTexel } from '@renderer/webGPU/core/materialFamily';
import { WUWA_TEXTURE_SLOTS, type WuwaTextureSlot } from './material/descriptor';

// The family's bind group layouts and the WGSL that declares them, from one table each, so the
// binder's entries, the layouts and the shaders' declarations cannot drift. Groups 0 (time),
// 1 (transform) and 3 (the shading frame) are the renderer's.

const MATERIAL_LAYOUT_ID = 'wuwaMaterialBindGroupLayout';
const OUTLINE_LAYOUT_ID = 'wuwaOutlineBindGroupLayout';

// Group 2 of the main pass: the params block, then each slot's texture and its own sampler (the
// texture's address and filter, as UE samples "from texture asset")
export const WUWA_MATERIAL_BINDINGS = {
  params: 0,
  textures: Object.fromEntries(
    Object.keys(WUWA_TEXTURE_SLOTS).map((slot, i) => [slot, 1 + 2 * i]),
  ) as Record<WuwaTextureSlot, number>,
  samplers: Object.fromEntries(
    Object.keys(WUWA_TEXTURE_SLOTS).map((slot, i) => [slot, 2 + 2 * i]),
  ) as Record<WuwaTextureSlot, number>,
} as const;

/** The WGSL name of a slot's sampler. */
export function wuwaSamplerName(slot: string): string {
  return `${slot}_sampler`;
}

// The family's own default texture, which the renderer creates from defaultTextures: a flat
// normal (0.5, 0.5, 1) with alpha 0.5
export const WUWA_DEFAULT_TEXTURES: Readonly<Record<string, FamilyDefaultTexel>> = {
  wuwa_default_normal: [128, 128, 255, 128],
};

// What an unbound slot reads (the renderer's default glTF textures and the family's): a missing
// normal map is flat, a missing mask lights everything, a missing highlight adds nothing, a
// missing TypeMask weighs no ramp in
export const WUWA_UNSET_TEXTURE: Record<WuwaTextureSlot, string> = {
  main_tex: 'gltf_default_white',
  mask_tex: 'gltf_default_white',
  normal_tex: 'wuwa_default_normal',
  ramp_tex: 'gltf_default_white',
  height_light_tex: 'gltf_default_black',
  type_mask_tex: 'gltf_default_black',
  matcap_tex: 'gltf_default_black',
  fur_tex: 'gltf_default_white',
  region_tex: 'gltf_default_black',
  sparkle_tex: 'gltf_default_black',
};

// Group 2 of the outline hull: its params block, the stroke's texture and a sampler
export const WUWA_OUTLINE_BINDINGS = { params: 0, mainTex: 1, sampler: 2 } as const;

// Read at layout creation, not module load: GPUShaderStage exists only where WebGPU does, and the
// shader catalog imports this module under Node
const fragment = () => GPUShaderStage.FRAGMENT;
const both = () => GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;

export function wuwaMaterialBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(MATERIAL_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(persistent(MATERIAL_LAYOUT_ID), {
      label: MATERIAL_LAYOUT_ID,
      entries: [
        { binding: WUWA_MATERIAL_BINDINGS.params, visibility: both(), buffer: { type: 'uniform' } },
        ...(Object.keys(WUWA_TEXTURE_SLOTS) as WuwaTextureSlot[]).flatMap(
          (slot): GPUBindGroupLayoutEntry[] => [
            {
              binding: WUWA_MATERIAL_BINDINGS.textures[slot],
              visibility: fragment(),
              texture: { sampleType: 'float' },
            },
            {
              binding: WUWA_MATERIAL_BINDINGS.samplers[slot],
              visibility: fragment(),
              sampler: { type: 'filtering' },
            },
          ],
        ),
      ],
    })
  );
}

export function wuwaOutlineBindGroupLayout(bindGroupManager: BindGroupManager): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(OUTLINE_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(persistent(OUTLINE_LAYOUT_ID), {
      label: OUTLINE_LAYOUT_ID,
      entries: [
        { binding: WUWA_OUTLINE_BINDINGS.params, visibility: both(), buffer: { type: 'uniform' } },
        {
          binding: WUWA_OUTLINE_BINDINGS.mainTex,
          visibility: fragment(),
          texture: { sampleType: 'float' },
        },
        {
          binding: WUWA_OUTLINE_BINDINGS.sampler,
          visibility: fragment(),
          sampler: { type: 'filtering' },
        },
      ],
    })
  );
}

/** The main pass's group-2 declarations (generated/wuwa_material_bindings.wgsl). */
export function wuwaMaterialBindingsWgsl(): string {
  const b = WUWA_MATERIAL_BINDINGS;
  return [
    '// Generated from render/resources.ts: do not edit',
    `@group(2) @binding(${b.params}) var<uniform> wuwa_material: WuwaMaterialParams;`,
    ...(Object.keys(b.textures) as WuwaTextureSlot[]).flatMap((slot) => [
      `@group(2) @binding(${b.textures[slot]}) var ${slot}: texture_2d<f32>;`,
      `@group(2) @binding(${b.samplers[slot]}) var ${wuwaSamplerName(slot)}: sampler;`,
    ]),
    '',
  ].join('\n');
}

/** The outline hull's group-2 declarations (generated/wuwa_outline_bindings.wgsl). */
export function wuwaOutlineBindingsWgsl(): string {
  const b = WUWA_OUTLINE_BINDINGS;
  return [
    '// Generated from render/resources.ts: do not edit',
    `@group(2) @binding(${b.params}) var<uniform> wuwa_outline: WuwaOutlineParams;`,
    `@group(2) @binding(${b.mainTex}) var outline_main_tex: texture_2d<f32>;`,
    `@group(2) @binding(${b.sampler}) var outline_sampler: sampler;`,
    '',
  ].join('\n');
}
