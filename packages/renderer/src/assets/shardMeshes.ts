import { restWorldMatrices } from '@animation/rig';
import { mat4 } from 'gl-matrix';
import type { ShardMesh, ShardTexture } from '../geometry/shards/types';
import { createGltfVertexBufferLayout } from '../webGPU/core/pipeline/vertexLayouts';
import { assetRegistry } from '../webGPU/core/AssetRegistry';
import type { GeometryData } from '../geometry/GeometryFactory';
import type { ByteSource } from './download';
import type { GLTFModel } from './GltfModel';

const LAYOUT = createGltfVertexBufferLayout();
const STRIDE = Number(LAYOUT.arrayStride) / 4;
const offsetOf = (location: number) =>
  Array.from(LAYOUT.attributes).find((a) => a.shaderLocation === location)!.offset / 4;
const POSITION = offsetOf(0);
const UV = offsetOf(2);
const JOINTS = offsetOf(5);
const WEIGHTS = offsetOf(6);

/** Texels already decoded, `id` naming them as a ByteSource's does its bytes. */
export interface ShardTexels {
  readonly id: string;
  readonly texels: ShardTexture;
}

/** A primitive of a model that breaks with it, and the colour it shows. */
export interface ShardPart {
  // Index into the model's instances, and the primitive of that instance's mesh
  instance: number;
  primitive: number;
  // Its base colour file or texels, when it has any, and the linear colour over it
  texture?: ByteSource | ShardTexels;
  color: readonly [number, number, number];
}

/** What a body is cut from: its meshes, and the textures they name. */
export interface ShardSource {
  meshes: ShardMesh[];
  textures: (ByteSource | ShardTexels)[];
}

/** A mesh no glTF document holds, all of it in one linear colour over its texture. */
export function geometryShards(
  { vertices, vertexCount, indices, primitiveType, vertexFormat }: GeometryData,
  color: readonly [number, number, number],
  texture?: ByteSource | ShardTexels,
): ShardSource {
  if (primitiveType !== 'triangle-list' || vertexFormat === 'pmx') {
    throw new Error(`[geometryShards] no solid in ${vertexFormat} vertices of a ${primitiveType}`);
  }
  // Every format starts with the position; those with texcoords have them after the normal
  const stride = vertices.length / vertexCount;
  const mapped = vertexFormat === 'full' || vertexFormat === 'gltf';
  const positions = new Float32Array(3 * vertexCount);
  const uvs = new Float32Array(2 * vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    positions.set(vertices.subarray(v * stride, v * stride + 3), 3 * v);
    if (mapped) uvs.set(vertices.subarray(v * stride + UV, v * stride + UV + 2), 2 * v);
  }
  const mesh: ShardMesh = {
    positions,
    uvs,
    nodes: new Int32Array(vertexCount),
    indices:
      indices.length > 0 ? indices.slice() : Uint32Array.from({ length: vertexCount }, (_, i) => i),
    texture: texture && 0,
    color,
  };
  return { meshes: [mesh], textures: texture ? [texture] : [] };
}

/**
 * `parts` of a model in its rest pose, every vertex with the node that carries it, and the
 * textures they name, each once.
 */
export function shardMeshes(model: GLTFModel, parts: readonly ShardPart[]): ShardSource {
  const rest = restWorldMatrices(model);
  const textures: (ByteSource | ShardTexels)[] = [];
  const meshes = parts.map(({ instance: index, primitive, texture, color }) => {
    const instance = model.instances[index];
    const { geometry } = model.meshes[instance.meshIndex].primitives[primitive];
    if (geometry.vertexFormat !== 'gltf') {
      throw new Error(`[shardMeshes] ${geometry.vertexFormat} vertices carry no nodes`);
    }
    const skin = instance.skinIndex === undefined ? undefined : model.skins?.[instance.skinIndex];
    const palette = skin?.joints.map((node, i) =>
      mat4.multiply(
        mat4.create(),
        rest.subarray(node * 16, node * 16 + 16),
        skin.inverseBindMatrices.subarray(i * 16, i * 16 + 16),
      ),
    );
    const floats = geometry.vertices;
    const ints = new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
    const count = geometry.vertexCount;
    const positions = new Float32Array(3 * count);
    const uvs = new Float32Array(2 * count);
    const nodes = new Int32Array(count).fill(instance.node);
    for (let v = 0; v < count; v++) {
      const at = v * STRIDE;
      const x = floats[at + POSITION];
      const y = floats[at + POSITION + 1];
      const z = floats[at + POSITION + 2];
      uvs[2 * v] = floats[at + UV];
      uvs[2 * v + 1] = floats[at + UV + 1];
      if (!skin || !palette) {
        addPlaced(positions, 3 * v, instance.worldMatrix, x, y, z, 1);
        continue;
      }
      let heaviest = 0;
      for (let k = 0; k < 4; k++) {
        const weight = floats[at + WEIGHTS + k];
        if (!(weight > 0)) continue;
        const joint = ints[at + JOINTS + k];
        addPlaced(positions, 3 * v, palette[joint], x, y, z, weight);
        if (weight > heaviest) {
          heaviest = weight;
          nodes[v] = skin.joints[joint];
        }
      }
    }
    let file: number | undefined;
    if (texture) {
      file = textures.findIndex((known) => known.id === texture.id);
      if (file < 0) file = textures.push(texture) - 1;
    }
    return { positions, uvs, nodes, indices: geometry.indices.slice(), texture: file, color };
  });
  return { meshes, textures };
}

/**
 * All of a model the document's own materials draw, as parts to break. A base colour the registry
 * holds as a device's blocks cannot be read back: such a part shows its factor alone.
 */
export function gltfShardParts(model: GLTFModel): ShardPart[] {
  return model.instances.flatMap(({ meshIndex }, instance) =>
    model.meshes[meshIndex].primitives.flatMap(({ material }, primitive): ShardPart[] => {
      if (material.materialType !== 'gltf') return [];
      const [r, g, b] = material.baseColorFactor;
      const id = material.baseColorTexture;
      const image = id && assetRegistry.getAssetDescriptor<'texture'>(id)?.rawData;
      const texture =
        id && image && 'data' in image && image.data instanceof Uint8ClampedArray
          ? { id, texels: { width: image.width, height: image.height, data: image.data } }
          : undefined;
      return [{ instance, primitive, texture, color: [r, g, b] }];
    }),
  );
}

function addPlaced(
  out: Float32Array,
  at: number,
  m: mat4,
  x: number,
  y: number,
  z: number,
  weight: number,
): void {
  out[at] += weight * (m[0] * x + m[4] * y + m[8] * z + m[12]);
  out[at + 1] += weight * (m[1] * x + m[5] * y + m[9] * z + m[13]);
  out[at + 2] += weight * (m[2] * x + m[6] * y + m[10] * z + m[14]);
}
