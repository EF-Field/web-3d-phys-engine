import { sceneDepthCompare } from '../../../frame/sceneDepth';
import type { ForwardStageGlobals } from '../materialFamily';
import { createGltfVertexBufferLayout } from './vertexLayouts';

/** A family's inverted-hull outline pipeline: what differs between families and materials. */
export interface HullPipeline {
  label: string;
  layoutLabel: string;
  /** Holds `vs_main`, which extrudes the hull, and `fs_main`, which colors the stroke. */
  module: GPUShaderModule;
  group2: GPUBindGroupLayout;
  /** Scene depth convention applied (sceneDepthCompare). */
  depthCompare: GPUCompareFunction;
  stencil?: Partial<GPUDepthStencilState>;
}

/**
 * An inverted hull drawn in the forward pass: the front faces culled so only the extruded
 * back-facing shell shows, its depth written, its color blended by the alpha the fragment writes.
 */
export function describeHullPipeline(
  hull: HullPipeline,
  globals: ForwardStageGlobals,
): GPURenderPipelineDescriptor {
  const { module } = hull;
  return {
    label: hull.label,
    layout: globals.pipelineLayout(hull.group2, hull.layoutLabel),
    vertex: { module, entryPoint: 'vs_main', buffers: [createGltfVertexBufferLayout()] },
    fragment: {
      module,
      entryPoint: 'fs_main',
      targets: [
        {
          format: globals.colorFormat(),
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
    depthStencil: {
      format: globals.depthStencilFormat(),
      depthWriteEnabled: true,
      depthCompare: sceneDepthCompare(hull.depthCompare),
      ...hull.stencil,
    },
  };
}
