import { ParticleBatch } from '../../../frame/types';
import { GeometryData, VertexFormat } from '../../../geometry/GeometryFactory';
import { WebGPUMaterialDescriptor } from '../../../material/types';
import type { MaterialFamilies } from '../materialFamily';
import { convertToGpuPipelineKey, generateSemanticPipelineKey, GpuBlendState } from './types';

/** The shader a regular-family particle material draws with unless it names its own. */
export const PARTICLE_UNLIT_SHADER_ID = 'particle_unlit_shader';

// The billboard shape: the unit quad in [-0.5, 0.5]², facing +z, v = 0 on the top edge
// (core/particle_expand.wgsl conventions).
const UNIT_QUAD_ID = 'particle_unit_quad';
const UNIT_QUAD: GeometryData = {
  // position(3) normal(3) uv(2)
  vertices: new Float32Array([
    ...[-0.5, -0.5, 0, 0, 0, 1, 0, 1],
    ...[0.5, -0.5, 0, 0, 0, 1, 1, 1],
    ...[0.5, 0.5, 0, 0, 0, 1, 1, 0],
    ...[-0.5, 0.5, 0, 0, 0, 1, 0, 0],
  ]),
  indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  vertexCount: 4,
  indexCount: 6,
  vertexFormat: 'full',
  primitiveType: 'triangle-list',
  bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
};

/**
 * The per-vertex shape of a batch (buffer 0): the shared unit quad, or the batch's particle
 * mesh under its own geometry identity.
 */
export function particleShape(batch: ParticleBatch): { geometryId: string; data: GeometryData } {
  if (batch.mode !== 'mesh') {
    return { geometryId: UNIT_QUAD_ID, data: UNIT_QUAD };
  }
  if (!batch.meshGeometryId || !batch.meshGeometry) {
    throw new Error(`Mesh particle batch ${batch.batchKey} carries no mesh geometry`);
  }
  return { geometryId: batch.meshGeometryId, data: batch.meshGeometry };
}

/**
 * Shader id of a batch's material. A family material draws the family's particle shader, keyed
 * by the renderer's vertex streams (they decide what its TEXCOORDs carry); a regular material
 * draws its custom shader or the unlit particle shader.
 */
export function particleShaderId(batch: ParticleBatch, families: MaterialFamilies): string {
  const material = batch.material;
  const family = families.of(material.materialType);
  if (!family) {
    return (material as WebGPUMaterialDescriptor).customShaderId ?? PARTICLE_UNLIT_SHADER_ID;
  }
  if (!family.particleShaderId) {
    throw new Error(`Material family '${family.materialType}' draws no particles`);
  }
  return family.particleShaderId(material, batch.vertexStreams);
}

/**
 * Everything that makes two particle pipelines differ. A particle never writes depth (it is
 * sorted, not depth-resolved) and always tests against the scene's. Blend, culling, the depth
 * comparison and the stencil role (a VFXDecal box keeps off the characters) come from the
 * material through the same derivation as a mesh draw's (semantic key → GPU key), so a
 * material means the same thing on a mesh and on particles.
 * The render mode is not here: it is a uniform, and only changes the pipeline through the
 * shape it draws (the quad's vertex format vs a mesh's).
 */
export interface ParticlePipelineState {
  shaderId: string;
  shapeFormat: VertexFormat;
  blendState: GpuBlendState;
  cullMode: GPUCullMode;
  depthCompare: GPUCompareFunction;
  stencil: string;
}

export function particlePipelineState(
  batch: ParticleBatch,
  families: MaterialFamilies,
): ParticlePipelineState {
  const shape = particleShape(batch).data;
  const gpuKey = convertToGpuPipelineKey(
    generateSemanticPipelineKey(
      batch.material,
      shape,
      {},
      families.of(batch.material.materialType),
    ),
  );
  return {
    shaderId: particleShaderId(batch, families),
    shapeFormat: shape.vertexFormat,
    blendState: gpuKey.blendState,
    cullMode: gpuKey.cullMode,
    depthCompare: gpuKey.depthCompare,
    stencil: gpuKey.stencil,
  };
}

export function particlePipelineKey(state: ParticlePipelineState): string {
  return [
    'particle',
    state.shaderId,
    state.shapeFormat,
    state.blendState,
    state.cullMode,
    state.depthCompare,
    state.stencil,
  ].join('|');
}
