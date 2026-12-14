import type { ReadonlyVec3 } from 'gl-matrix';
import type { GeometryData } from './GeometryFactory';
import { GLTF_VERTEX_FLOATS, GLTF_VERTEX_ATTRIBUTES } from './gltfVertex';

// Each face: its outward normal axis and sign. Its in-face axes are the next two, cyclically
// (u × v is the axis), with u flipped on a negative face, so the corners run counter-clockwise
// seen from outside
const FACES = [0, 1, 2].flatMap((axis) =>
  [1, -1].map((sign) => ({ axis, sign, u: (axis + 1) % 3, v: (axis + 2) % 3 })),
);

/**
 * A box of `halfExtents` centred on the origin, in the glTF vertex layout instanced glTF-family
 * shaders take: four vertices a face (flat normals), texcoord 0 spanning each face.
 */
export function createGltfBox(halfExtents: ReadonlyVec3): GeometryData {
  const vertices = new Float32Array(FACES.length * 4 * GLTF_VERTEX_FLOATS);
  const indices = new Uint16Array(FACES.length * 6);
  const corner = [0, 0, 0];
  FACES.forEach(({ axis, sign, u, v }, face) => {
    const uSign = sign;
    for (let i = 0; i < 4; i++) {
      const su = i === 1 || i === 2 ? 1 : -1;
      const sv = i >= 2 ? 1 : -1;
      corner[axis] = sign * halfExtents[axis];
      corner[u] = su * uSign * halfExtents[u];
      corner[v] = sv * halfExtents[v];
      const normal = [0, 0, 0];
      normal[axis] = sign;
      const tangent = [0, 0, 0];
      tangent[u] = uSign;
      // position, normal, uv0, uv1, color, joints (zero bits), weights, tangent
      vertices.set(
        [
          corner[0],
          corner[1],
          corner[2],
          normal[0],
          normal[1],
          normal[2],
          (su + 1) / 2,
          (1 - sv) / 2,
          0,
          0,
          1,
          1,
          1,
          1,
          0,
          0,
          0,
          0,
          1,
          0,
          0,
          0,
          tangent[0],
          tangent[1],
          tangent[2],
          1,
        ],
        (face * 4 + i) * GLTF_VERTEX_FLOATS,
      );
    }
    const base = face * 4;
    indices.set([base, base + 1, base + 2, base, base + 2, base + 3], face * 6);
  });
  return {
    vertices,
    indices,
    vertexCount: FACES.length * 4,
    indexCount: indices.length,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: {
      min: [-halfExtents[0], -halfExtents[1], -halfExtents[2]],
      max: [halfExtents[0], halfExtents[1], halfExtents[2]],
    },
    vertexAttributes: GLTF_VERTEX_ATTRIBUTES,
  };
}
