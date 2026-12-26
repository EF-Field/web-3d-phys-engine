import type { RestSkinnedVertices } from '@animation/cloth/tips';
import type { GeometryData } from '../geometry/GeometryFactory';
import { createGltfVertexBufferLayout } from '../webGPU/core/pipeline/vertexLayouts';
import type { GLTFModel, GLTFSkin } from './GltfModel';

const LAYOUT = createGltfVertexBufferLayout();
const STRIDE = Number(LAYOUT.arrayStride) / 4;
const offsetOf = (location: number) =>
  Array.from(LAYOUT.attributes).find((a) => a.shaderLocation === location)!.offset / 4;
const JOINTS = offsetOf(5);
const WEIGHTS = offsetOf(6);

// Each skinned glTF geometry of the model with the skin it is drawn with; a geometry two skins
// draw is left out, as its joint indices mean different nodes in each
export function skinnedGeometries(model: GLTFModel): Map<GeometryData, GLTFSkin> {
  const out = new Map<GeometryData, GLTFSkin | null>();
  for (const instance of model.instances) {
    const skin = instance.skinIndex === undefined ? undefined : model.skins?.[instance.skinIndex];
    if (!skin) continue;
    for (const primitive of model.meshes[instance.meshIndex].primitives) {
      const geometry = primitive.geometry;
      if (geometry.vertexFormat !== 'gltf') continue;
      const known = out.get(geometry);
      out.set(geometry, known === undefined || known === skin ? skin : null);
    }
  }
  return new Map([...out].filter((e): e is [GeometryData, GLTFSkin] => e[1] !== null));
}

/** A skinned vertex's four (node, weight) pairs, -1 for an unused one, and its position. */
export interface SkinnedVertex {
  nodes: number[];
  weights: number[];
  position: number[];
}

/** Reads vertex `v` of a geometry of the model's (skinnedGeometries) into `out`. */
export function readSkinnedVertex(
  geometry: GeometryData,
  skin: GLTFSkin,
  v: number,
  out: SkinnedVertex,
): void {
  const floats = geometry.vertices;
  const ints = new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
  const base = v * STRIDE;
  for (let k = 0; k < 4; k++) {
    out.weights[k] = floats[base + WEIGHTS + k];
    out.nodes[k] = out.weights[k] > 0 ? skin.joints[ints[base + JOINTS + k]] : -1;
  }
  for (let k = 0; k < 3; k++) out.position[k] = floats[base + k];
}

/** Binds vertex `v` to joints of its skin by `weights`. */
export function writeSkinnedVertex(
  geometry: GeometryData,
  v: number,
  joints: readonly number[],
  weights: readonly number[],
): void {
  const floats = geometry.vertices;
  const ints = new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
  const base = v * STRIDE;
  for (let k = 0; k < 4; k++) {
    ints[base + JOINTS + k] = joints[k];
    floats[base + WEIGHTS + k] = weights[k];
  }
}

/** Every skinned vertex of the model, as the cloth's rest-pose passes visit them. */
export function skinnedVertices(model: GLTFModel): RestSkinnedVertices {
  const geometries = skinnedGeometries(model);
  return (visit) => {
    const vertex: SkinnedVertex = { nodes: [], weights: [], position: [] };
    for (const [geometry, skin] of geometries) {
      for (let v = 0; v < geometry.vertexCount; v++) {
        readSkinnedVertex(geometry, skin, v, vertex);
        visit(vertex.nodes, vertex.weights, vertex.position);
      }
    }
  };
}
