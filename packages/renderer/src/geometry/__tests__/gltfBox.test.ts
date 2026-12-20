import { describe, expect, it } from 'vitest';
import { createGltfBox } from '../gltfBox';
import { GLTF_VERTEX_FLOATS } from '../gltfVertex';

const FLOATS = GLTF_VERTEX_FLOATS;

describe('createGltfBox', () => {
  it('winds every triangle counter-clockwise seen from outside, along its face normal', () => {
    const box = createGltfBox([1, 0.5, 2]);
    const v = box.vertices as Float32Array;
    const at = (i: number) => [v[i * FLOATS], v[i * FLOATS + 1], v[i * FLOATS + 2]];
    const indices = box.indices!;
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [at(indices[t]), at(indices[t + 1]), at(indices[t + 2])];
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      const normal = [3, 4, 5].map((k) => v[indices[t] * FLOATS + k]);
      // The winding's normal and the vertex normal agree, and point away from the center
      expect(n[0] * normal[0] + n[1] * normal[1] + n[2] * normal[2]).toBeGreaterThan(0);
      expect(a[0] * normal[0] + a[1] * normal[1] + a[2] * normal[2]).toBeGreaterThan(0);
    }
  });
});
