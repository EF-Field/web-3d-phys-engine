import { ParticleBatch } from '../../../frame/types';
import { GeometryData, VertexFormat } from '../../../geometry/GeometryFactory';
import { WebGPUMaterialDescriptor } from '../../../material/types';
import type { MaterialFamilies } from '../materialFamily';
import { convertToGpuPipelineKey, generateSemanticPipelineKey, GpuBlendState } from './types';

/** The shader a regular-family particle material draws with unless it names its own. */
export const PARTICLE_UNLIT_SHADER_ID = 'particle_unlit_shader';

// The billboard shape: the unit quad in [-0.5, 0.5]², facing +z, v = 0 on the top edge
// (core/particle_expand.wgsl conventions). Packed in the 26-float 'gltf' layout (with uv1 = uv0
// and vertex_color = white) so every particle shape — quad or glTF mesh — shares one buffer
// layout carrying position, normal, uv0, uv1 and COLOR_0.
const UNIT_QUAD_ID = 'particle_unit_quad';
function gltfQuadVertex(x: number, y: number, u: number, v: number): number[] {
  return [
    x, y, 0,          // position
    0, 0, 1,          // normal
    u, v,             // uv0
    u, v,             // uv1
    1, 1, 1, 1,       // color_0
    0, 0, 0, 0,       // joints_0
    0, 0, 0, 0,       // weights_0
    1, 0, 0, 1,       // tangent
  ];
}
const UNIT_QUAD: GeometryData = {
  vertices: new Float32Array([
    ...gltfQuadVertex(-0.5, -0.5, 0, 1),
    ...gltfQuadVertex(0.5, -0.5, 1, 1),
    ...gltfQuadVertex(0.5, 0.5, 1, 0),
    ...gltfQuadVertex(-0.5, 0.5, 0, 0),
  ]),
  indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  vertexCount: 4,
  indexCount: 6,
  vertexFormat: 'gltf',
  primitiveType: 'triangle-list',
  bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
};

const upgradedFullShapes = new WeakMap<GeometryData, GeometryData>();

function ensureGltfParticleShape(data: GeometryData): GeometryData {
  if (data.vertexFormat === 'gltf') return data;
  if (data.vertexFormat !== 'full') return data;
  const cached = upgradedFullShapes.get(data);
  if (cached) return cached;
  const src = data.vertices;
  const count = data.vertexCount;
  const dst = new Float32Array(count * 26);
  for (let i = 0; i < count; i++) {
    const s = i * 8;
    const d = i * 26;
    dst[d + 0] = src[s + 0];
    dst[d + 1] = src[s + 1];
    dst[d + 2] = src[s + 2];
    dst[d + 3] = src[s + 3];
    dst[d + 4] = src[s + 4];
    dst[d + 5] = src[s + 5];
    dst[d + 6] = src[s + 6];
    dst[d + 7] = src[s + 7];
    dst[d + 8] = src[s + 6];
    dst[d + 9] = src[s + 7];
    dst[d + 10] = 1;
    dst[d + 11] = 1;
    dst[d + 12] = 1;
    dst[d + 13] = 1;
    dst[d + 22] = 1;
    dst[d + 25] = 1;
  }
  const upgraded: GeometryData = { ...data, vertices: dst, vertexFormat: 'gltf' };
  upgradedFullShapes.set(data, upgraded);
  return upgraded;
}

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
  return { geometryId: batch.meshGeometryId, data: ensureGltfParticleShape(batch.meshGeometry) };
}

/**
 * Shader id of a batch's material. A family material draws the family's particle shader, keyed
 * by the renderer's vertex streams (they decide what its TEXCOORDs carry); a regular material
 * draws its custom shader or the unlit particle shader.
 */
export function particleShaderId(batch: ParticleBatch, families: MaterialFamilies): string {
  const material = batch.material;
  const family = families.of(material.materialType);
  return family
    ? family.particleShaderId(material, batch.vertexStreams)
    : ((material as WebGPUMaterialDescriptor).customShaderId ?? PARTICLE_UNLIT_SHADER_ID);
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

/**
 * True when a mesh-mode batch can invert triangle winding (explicit odd-flip flag, non-zero
 * random per-particle flip, or negative scale determinant on the batch world matrix).
 */
export function hasOddFlipMesh(batch: ParticleBatch): boolean {
  if (batch.mode !== 'mesh') return false;
  if (batch.hasOddFlip) return true;
  if (batch.flip[0] > 0 || batch.flip[1] > 0 || batch.flip[2] > 0) return true;
  const m = batch.worldMatrix;
  if (!m) return false;
  const det =
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[4] * (m[1] * m[10] - m[2] * m[9]) +
    m[8] * (m[1] * m[6] - m[2] * m[5]);
  return det < 0;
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
    // Mirrored mesh particles invert triangle winding; disable face culling so odd-flipped
    // instances (or mixed batches with random flip) never vanish.
    cullMode: hasOddFlipMesh(batch) ? 'none' : gpuKey.cullMode,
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
