import {
  HGRP_SAMPLER_BINDINGS,
  HGRP_STENCIL_CHARACTER_BIT,
  HGRP_STENCIL_EYE_BIT,
  HGRP_STENCIL_GATE_MASK,
  HGRPPermutation,
  hgrpPermutationShaderId,
  HGRPStencilRole,
  hgrpTextureBindings,
} from './material';
import { BindGroupManager } from '@renderer/webGPU/core/BindGroupManager';
import { BindGroupLayoutVisibility } from '@renderer/webGPU/core/types/constant';
import { persistent } from '@renderer/webGPU/core/resourceGraph';

/**
 * Bind group layouts for the HGRP material family. The group-2 entries derive from the
 * contract's slot tables (render/material) — the same source MaterialBinder builds the
 * bind group entries from and the generated WGSL declares them from, so the three cannot
 * drift. The outline pass's private group 2 is declared here; group 3 (per-frame globals) in
 * shadingResources.ts.
 */

// Group 2 for the HGRP outline stage: the material uniform (same buffer as the variant bind
// group; outline_width/offset_z are read in the vertex stage) plus the base map for the
// outline color, the _OutlineMask width mask (sampled in the VERTEX stage via
// textureSampleLevel, hence the sampler/mask visibilities). One layout for every variant; the matching
// declarations are hand-written in passes/hgrp_outline.wgsl.
export const HGRP_OUTLINE_BIND_GROUP_LAYOUT_ID = 'hgrpOutlineBindGroupLayout';

// The visibility enum, not GPUShaderStage: a browser without WebGPU lacks that global, and reading it
// here would fail the page's imports before anything can say so.
export const HGRP_OUTLINE_BIND_GROUP_ENTRIES: readonly GPUBindGroupLayoutEntry[] = [
  {
    binding: 0,
    visibility: BindGroupLayoutVisibility.VERTEX_FRAGMENT,
    buffer: { type: 'uniform' },
  },
  {
    binding: 1,
    visibility: BindGroupLayoutVisibility.FRAGMENT,
    texture: { sampleType: 'float' },
  },
  {
    binding: 2,
    visibility: BindGroupLayoutVisibility.VERTEX_FRAGMENT,
    sampler: { type: 'filtering' },
  },
  {
    binding: 3,
    visibility: BindGroupLayoutVisibility.VERTEX,
    texture: { sampleType: 'float' },
  },
];

export function getOrCreateHGRPOutlineBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  const existing = bindGroupManager.getBindGroupLayout(HGRP_OUTLINE_BIND_GROUP_LAYOUT_ID);
  if (existing) {
    return existing;
  }

  return bindGroupManager.createBindGroupLayout(persistent(HGRP_OUTLINE_BIND_GROUP_LAYOUT_ID), {
    entries: [...HGRP_OUTLINE_BIND_GROUP_ENTRIES],
    label: HGRP_OUTLINE_BIND_GROUP_LAYOUT_ID,
  });
}

// The stencil half of a depth-stencil state for one HGRP stencil role (render/material
// hgrpStencilRole; the authored PreGBuffer / OverlayShadow stencil blocks, hgrp-shading-model §5).
// The reference value is pass state the encoder sets per material (hgrpStencilRef).
export function hgrpStencilState(role: HGRPStencilRole): Partial<GPUDepthStencilState> {
  switch (role) {
    case 'stamp': {
      const face: GPUStencilFaceState = { compare: 'always', passOp: 'replace' };
      return { stencilFront: face, stencilBack: face };
    }
    case 'hairYield': {
      // Passes only where the eye bit is clear: ref & 16 = 0 >= stencil & 16. The write mask
      // leaves the eye bit alone.
      const face: GPUStencilFaceState = { compare: 'greater-equal', passOp: 'replace' };
      return {
        stencilFront: face,
        stencilBack: face,
        stencilReadMask: HGRP_STENCIL_EYE_BIT,
        stencilWriteMask: 0xff & ~HGRP_STENCIL_EYE_BIT,
      };
    }
    case 'gate': {
      const face: GPUStencilFaceState = { compare: 'equal' };
      return { stencilFront: face, stencilBack: face, stencilReadMask: HGRP_STENCIL_GATE_MASK };
    }
    case 'decal': {
      const face: GPUStencilFaceState = { compare: 'equal' };
      return {
        stencilFront: face,
        stencilBack: face,
        stencilReadMask: HGRP_STENCIL_CHARACTER_BIT,
        stencilWriteMask: 0,
      };
    }
    default:
      return {};
  }
}

// Group 2 of one HGRP permutation: the uniform block, the enabled subsystems' texture slots
// (binding numbers are the variant table's, see render/material/textures.ts), an effect variant's
// per-slot samplers and the two shared samplers. Cached by the permutation's shader id.
export function getOrCreateHGRPMaterialBindGroupLayout(
  bindGroupManager: BindGroupManager,
  permutation: HGRPPermutation,
): GPUBindGroupLayout {
  const layoutId = `hgrp_material_layout:${hgrpPermutationShaderId(permutation)}`;

  const existing = bindGroupManager.getBindGroupLayout(layoutId);
  if (existing) {
    return existing;
  }

  // The vertex stage reads the group too: the base-map tiling from the uniform and, for the
  // fur, the direction map's length channel through the clamp sampler.
  const stages = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const entries: GPUBindGroupLayoutEntry[] = [
    // Material uniforms (HGRPMaterialParams / HGRPVfxParams)
    {
      binding: 0,
      visibility: stages,
      buffer: { type: 'uniform' },
    },
    ...hgrpTextureBindings(permutation).flatMap((tex): GPUBindGroupLayoutEntry[] => [
      {
        binding: tex.binding,
        visibility: stages,
        texture: { sampleType: 'float' },
      },
      ...(tex.sampler
        ? [
            {
              binding: tex.sampler.binding,
              visibility: stages,
              sampler: { type: 'filtering' as GPUSamplerBindingType },
            },
          ]
        : []),
    ]),
    {
      binding: HGRP_SAMPLER_BINDINGS.base,
      visibility: stages,
      sampler: { type: 'filtering' },
    },
    {
      binding: HGRP_SAMPLER_BINDINGS.ramp,
      visibility: stages,
      sampler: { type: 'filtering' },
    },
  ];

  return bindGroupManager.createBindGroupLayout(persistent(layoutId), {
    entries,
    label: layoutId,
  });
}
