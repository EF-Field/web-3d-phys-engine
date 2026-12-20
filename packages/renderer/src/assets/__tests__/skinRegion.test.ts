import { describe, expect, it } from 'vitest';
import type { GeometryData } from '../../geometry/GeometryFactory';
import type { GLTFModel } from '../GltfModel';
import { instancesOn, restCentreOn } from '../skinRegion';
import { GLTF_VERTEX_FLOATS } from '../../geometry/gltfVertex';

const STRIDE = GLTF_VERTEX_FLOATS;

// One vertex per row: position, then joints (slots 14..17) and weights (18..21)
function mesh(rows: { p: number[]; joints: number[]; weights: number[] }[]) {
  const vertices = new Float32Array(rows.length * STRIDE);
  const ints = new Uint32Array(vertices.buffer);
  rows.forEach(({ p, joints, weights }, v) => {
    vertices.set(p, v * STRIDE);
    ints.set(joints, v * STRIDE + 14);
    vertices.set(weights, v * STRIDE + 18);
  });
  const geometry = { vertices, vertexCount: rows.length, vertexFormat: 'gltf' } as GeometryData;
  return { name: '', primitives: [{ geometry }] };
}

const node = (children: number[], y = 0) => ({
  name: '',
  children,
  translation: [0, y, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
});
// Inverse of a translation up by y
const down = (y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -y, 0, 1];

// Nodes: spine 0 > head 1 (one up) > hair 2; the skin lists them hair, spine, head
const model = {
  nodes: [node([1]), node([2], 1), node([])],
  roots: [0],
  skins: [
    {
      joints: [2, 0, 1],
      inverseBindMatrices: new Float32Array([...down(1), ...down(0), ...down(1)]),
    },
  ],
  meshes: [
    mesh([{ p: [0, 2, 0], joints: [0, 2, 0, 0], weights: [0.5, 0.5, 0, 0] }]),
    mesh([{ p: [0, 1, 0], joints: [1, 2, 0, 0], weights: [0.5, 0.5, 0, 0] }]),
    mesh([
      { p: [1, 1.5, 2], joints: [2, 0, 0, 0], weights: [1, 0, 0, 0] },
      { p: [-1, 1.5, 2], joints: [2, 0, 0, 0], weights: [1, 0, 0, 0] },
    ]),
    mesh([]),
  ],
  instances: [
    { meshIndex: 0, skinIndex: 0, node: 0 },
    { meshIndex: 1, skinIndex: 0, node: 0 },
    { meshIndex: 2, skinIndex: 0, node: 0 },
    { meshIndex: 3, node: 2 },
    { meshIndex: 3, node: 0 },
  ],
} as unknown as GLTFModel;

describe('skin region', () => {
  it('takes the meshes mostly on a joint or below it, and the rigid ones hung there', () => {
    expect(instancesOn(model, 1, 0.6)).toEqual([0, 2, 3]);
  });

  it('finds the middle of a mesh in a joint’s frame', () => {
    expect(restCentreOn(model, 1, [2])).toEqual([0, 0.5, 2]);
    expect(restCentreOn(model, 1, [])).toBeUndefined();
  });
});
