import { BindGroupManager } from './BindGroupManager';
import { persistent } from './resourceGraph';

// Bind group layouts the renderer's shading owns whatever material family draws: the per-frame
// shading globals (group 3 of every family pipeline), the character shadow caster's cutout group
// and the depth-only passes' clip group.

// Group 3 for every material family pipeline and the instance / particle stages: per-frame
// global resources — the prepass depth texture read by the screen-space rim, the SceneLighting
// uniform (key light + the character shader's engine globals) and the material debug view
// selector. One bind group per frame (owned by WebGPURenderer), shared across all those draws.
export const SHADING_FRAME_BIND_GROUP_LAYOUT_ID = 'shadingFrameBindGroupLayout';

export function getOrCreateShadingFrameBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  const existing = bindGroupManager.getBindGroupLayout(SHADING_FRAME_BIND_GROUP_LAYOUT_ID);
  if (existing) {
    return existing;
  }

  return bindGroupManager.createBindGroupLayout(persistent(SHADING_FRAME_BIND_GROUP_LAYOUT_ID), {
    entries: [
      {
        binding: 0,
        // Vertex-visible as well: the outline's vertex stage reads the framebuffer size off
        // this texture for the stroke width's half-pixel floor.
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'depth' },
      },
      {
        binding: 1,
        // Vertex-visible as well: the effect shaders' vertex stages measure their metre lengths
        // (the pull toward the camera, world-axis offsets) by the world's units per metre.
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        // The punctual lights (renderer/sceneLights.ts), walked by the shading's additional-light
        // loop. A storage buffer because a scene runs to a few hundred lights. The lights, the
        // shadow maps and the environment are vertex-visible as well: a family may light its
        // heavily overdrawn surfaces per vertex.
        binding: 3,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'read-only-storage' },
      },
      {
        // The key light's shadow maps (character, scene) and the non-filtering sampler their
        // depths are gathered with
        binding: 4,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'depth', viewDimension: '2d-array' },
      },
      {
        binding: 5,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        sampler: { type: 'non-filtering' },
      },
      {
        // The baked environment (renderer/passes/EnvironmentBakePass.ts): the IBL cubemap, its
        // trilinear sampler and the probe's spherical harmonics
        binding: 6,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: 'cube' },
      },
      {
        binding: 7,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' },
      },
      {
        binding: 8,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'read-only-storage' },
      },
      {
        // The scene color copy the distortion shaders sample (the authored shaders'
        // _SceneColorTexture, renderer/passes/ForwardPass.ts) and its linear clamp sampler
        binding: 9,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float' },
      },
      {
        binding: 10,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' },
      },
      {
        // The character rain textures (renderer/sceneWeather.ts) as one array — four separate
        // textures would cost the heaviest permutations their headroom under the default 16
        // sampled textures per stage — and their linear repeat sampler
        binding: 11,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 12,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' },
      },
      {
        // The character snow texture: its own size, so not a layer of the rain array; read
        // through the same sampler
        binding: 13,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float' },
      },
    ],
    label: SHADING_FRAME_BIND_GROUP_LAYOUT_ID,
  });
}

// Group 2 of the character shadow pass's cutout pipeline: the cutout uniform (tiling, threshold,
// UV set, mip bias), the one texture whose alpha cuts (the HGRP family, hgrpShadowCutout) and its
// sampler. Declared by hand in passes/character_shadow.wgsl.
export const CHARACTER_SHADOW_CUTOUT_BIND_GROUP_LAYOUT_ID = 'characterShadowCutoutBindGroupLayout';

export function getOrCreateCharacterShadowCutoutBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(CHARACTER_SHADOW_CUTOUT_BIND_GROUP_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(
      persistent(CHARACTER_SHADOW_CUTOUT_BIND_GROUP_LAYOUT_ID),
      {
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
        label: CHARACTER_SHADOW_CUTOUT_BIND_GROUP_LAYOUT_ID,
      },
    )
  );
}

// The group of a depth-only pass's clip pipeline that binds the material family's clip
// (MaterialFamily.depth clipLayout / bindClip).
export const DEPTH_CLIP_GROUP = 3;

// A pipeline layout's group indices are dense, so a pass whose dissolve pipeline uses group 3
// without groups 1..2 of its own fills them with an empty layout and an empty bind group.
const EMPTY_BIND_GROUP_LAYOUT_ID = 'emptyBindGroupLayout';

export function getOrCreateEmptyBindGroupLayout(
  bindGroupManager: BindGroupManager,
): GPUBindGroupLayout {
  return (
    bindGroupManager.getBindGroupLayout(EMPTY_BIND_GROUP_LAYOUT_ID) ??
    bindGroupManager.createBindGroupLayout(persistent(EMPTY_BIND_GROUP_LAYOUT_ID), {
      entries: [],
      label: EMPTY_BIND_GROUP_LAYOUT_ID,
    })
  );
}

export function getOrCreateEmptyBindGroup(bindGroupManager: BindGroupManager): GPUBindGroup {
  return bindGroupManager.createBindGroup(persistent('emptyBindGroup'), {
    layout: getOrCreateEmptyBindGroupLayout(bindGroupManager),
    entries: [],
    label: 'emptyBindGroup',
  });
}
