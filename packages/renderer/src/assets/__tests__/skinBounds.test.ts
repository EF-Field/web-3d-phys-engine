import { describe, expect, it } from 'vitest';
import type { GeometryData } from '../../geometry/GeometryFactory';
import { jointBoxes } from '../skinBounds';
import { GLTF_VERTEX_FLOATS } from '../../geometry/gltfVertex';

const STRIDE = GLTF_VERTEX_FLOATS;

// One vertex per row: position, then joints (slots 14..17) and weights (18..21)
function geometry(rows: { p: number[]; joints: number[]; weights: number[] }[]): GeometryData {
  const vertices = new Float32Array(rows.length * STRIDE);
  const ints = new Uint32Array(vertices.buffer);
  rows.forEach(({ p, joints, weights }, v) => {
    vertices.set(p, v * STRIDE);
    ints.set(joints, v * STRIDE + 14);
    vertices.set(weights, v * STRIDE + 18);
  });
  return {
    vertices,
    indices: new Uint16Array(0),
    vertexCount: rows.length,
    indexCount: 0,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: { min: [0, 0, 0], max: [0, 0, 0] },
  } as unknown as GeometryData;
}

describe('jointBoxes', () => {
  it('boxes the vertices each joint moves, skipping zero weights', () => {
    const boxes = jointBoxes(
      geometry([
        { p: [0, 0, 0], joints: [0, 1, 0, 0], weights: [1, 0, 0, 0] },
        { p: [1, 2, 3], joints: [0, 1, 0, 0], weights: [0.5, 0.5, 0, 0] },
        { p: [-1, 5, 0], joints: [1, 0, 0, 0], weights: [1, 0, 0, 0] },
      ]),
    );
    expect([...boxes.keys()].sort()).toEqual([0, 1]);
    expect(Array.from(boxes.get(0)!.min)).toEqual([0, 0, 0]);
    expect(Array.from(boxes.get(0)!.max)).toEqual([1, 2, 3]);
    expect(Array.from(boxes.get(1)!.min)).toEqual([-1, 2, 0]);
    expect(Array.from(boxes.get(1)!.max)).toEqual([1, 5, 3]);
  });
});
