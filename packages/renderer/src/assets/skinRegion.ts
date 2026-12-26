import { restWorldMatrices } from '@animation/rig';
import { mat4, vec3 } from 'gl-matrix';
import type { GeometryData } from '../geometry/GeometryFactory';
import { createGltfVertexBufferLayout } from '../webGPU/core/pipeline/vertexLayouts';
import type { GLTFModel } from './GltfModel';

const LAYOUT = createGltfVertexBufferLayout();
const STRIDE = Number(LAYOUT.arrayStride) / 4;
const offsetOf = (location: number) =>
  Array.from(LAYOUT.attributes).find((a) => a.shaderLocation === location)!.offset / 4;
const POSITION = offsetOf(0);
const JOINTS = offsetOf(5);
const WEIGHTS = offsetOf(6);

/**
 * The model's mesh instances that go with `node`: the skinned ones with more than `share` of
 * their weight on the node and what hangs below it, and the rigid ones below it.
 */
export function instancesOn(model: GLTFModel, node: number, share: number): number[] {
  const below = new Set<number>();
  const visit = (index: number) => {
    below.add(index);
    for (const child of model.nodes?.[index].children ?? []) visit(child);
  };
  visit(node);
  return model.instances.flatMap((instance, index) => {
    const skin = instance.skinIndex === undefined ? undefined : model.skins?.[instance.skinIndex];
    if (!skin) return below.has(instance.node) ? [index] : [];
    let on = 0;
    let all = 0;
    for (const { geometry } of model.meshes[instance.meshIndex].primitives) {
      eachWeight(geometry, (_, joint, weight) => {
        all += weight;
        if (below.has(skin.joints[joint])) on += weight;
      });
    }
    return on > share * all ? [index] : [];
  });
}

/** The model's skinned mesh instances any of `nodes` moves a vertex of. */
export function instancesMovedBy(model: GLTFModel, nodes: ReadonlySet<number>): Set<number> {
  const moved = new Set<number>();
  model.instances.forEach(({ meshIndex, skinIndex }, index) => {
    const skin = skinIndex === undefined ? undefined : model.skins?.[skinIndex];
    if (!skin) return;
    for (const { geometry } of model.meshes[meshIndex].primitives) {
      eachWeight(geometry, (_, joint) => {
        if (nodes.has(skin.joints[joint])) moved.add(index);
      });
    }
  });
  return moved;
}

/**
 * The middle of the skinned `instances`' vertices in the model's rest pose, in the frame of
 * `node`: the node's posed world matrix takes it to where it is drawn. Undefined when they have
 * no skinned vertex.
 */
export function restCentreOn(
  model: GLTFModel,
  node: number,
  instances: readonly number[],
): [number, number, number] | undefined {
  const rest = restWorldMatrices(model);
  const matrixOf = (index: number) => rest.subarray(index * 16, index * 16 + 16) as mat4;
  const sum = vec3.create();
  const point = vec3.create();
  const palette = mat4.create();
  let total = 0;
  for (const index of instances) {
    const { meshIndex, skinIndex } = model.instances[index];
    const skin = skinIndex === undefined ? undefined : model.skins?.[skinIndex];
    if (!skin) continue;
    const palettes = skin.joints.map((joint, k) =>
      mat4.clone(
        mat4.multiply(
          palette,
          matrixOf(joint),
          skin.inverseBindMatrices.subarray(k * 16, k * 16 + 16) as mat4,
        ),
      ),
    );
    for (const { geometry } of model.meshes[meshIndex].primitives) {
      eachWeight(geometry, (base, joint, weight) => {
        const { vertices } = geometry;
        vec3.set(
          point,
          vertices[base + POSITION],
          vertices[base + POSITION + 1],
          vertices[base + POSITION + 2],
        );
        vec3.transformMat4(point, point, palettes[joint]);
        vec3.scaleAndAdd(sum, sum, point, weight);
        total += weight;
      });
    }
  }
  const inverse = mat4.invert(mat4.create(), matrixOf(node));
  if (total === 0 || !inverse) return undefined;
  vec3.scale(sum, sum, 1 / total);
  vec3.transformMat4(sum, sum, inverse);
  return [sum[0], sum[1], sum[2]];
}

// Each nonzero weight of each vertex: the vertex's first float, the joint (an index into the
// skin) and the weight
function eachWeight(
  geometry: GeometryData,
  visit: (base: number, joint: number, weight: number) => void,
): void {
  if (geometry.vertexFormat !== 'gltf') return;
  const floats = geometry.vertices;
  const ints = new Uint32Array(floats.buffer, floats.byteOffset, floats.length);
  for (let v = 0; v < geometry.vertexCount; v++) {
    const base = v * STRIDE;
    for (let k = 0; k < 4; k++) {
      const weight = floats[base + WEIGHTS + k];
      if (weight > 0) visit(base, ints[base + JOINTS + k], weight);
    }
  }
}
