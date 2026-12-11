import { GpuBlendState } from './types';

/**
 * The WebGPU blend of a GpuBlendState — the single definition shared by the material
 * pipelines (PipelineManager) and the pass-private ones that blend by material (particles).
 * Undefined for 'replace': no blending.
 */
export function gpuBlendStateFor(state: GpuBlendState): GPUBlendState | undefined {
  switch (state) {
    case 'alpha-blend':
      return {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
    case 'alpha-blend-premultiplied':
      // Colour already scaled by coverage: no second multiply by src alpha
      return {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
    case 'multiply':
      // The color is a per-channel attenuation of what is already there (dst x src); alpha
      // accumulates. The overlay-shadow shells' Blend Zero SrcColor, One One.
      return {
        color: { srcFactor: 'zero', dstFactor: 'src', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      };
    case 'additive':
      // Blend One One: the source is added to what is there, color and alpha alike
      return {
        color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      };
    case 'additive-alpha':
      // Blend SrcAlpha One: Unity additive with straight-alpha coverage scaling (VFXBaseV2)
      return {
        color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
      };
    case 'replace':
      return undefined;
  }
}
