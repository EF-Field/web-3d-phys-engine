import type { GeometryData } from './GeometryFactory';
import { GLTF_VERTEX_FLOATS, GLTF_VERTEX_ATTRIBUTES } from './gltfVertex';

/**
 * The unit square in the xz plane, centred on the origin, facing +y, cut into `columns` × `rows`
 * cells so a vertex shader can bend it, in the glTF vertex layout instanced glTF-family shaders
 * take: texcoord 0 runs from (0, 0) at x = −0.5, z = −0.5 to (1, 1), its u along x.
 */
export function createGltfGrid(columns: number, rows: number): GeometryData {
  const vertexCount = (columns + 1) * (rows + 1);
  const vertices = new Float32Array(vertexCount * GLTF_VERTEX_FLOATS);
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      const u = i / columns;
      const v = j / rows;
      // position, normal, uv0, uv1, color, joints (zero bits), weights, tangent
      vertices.set(
        [u - 0.5, 0, v - 0.5, 0, 1, 0, u, v, u, v, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1],
        (j * (columns + 1) + i) * GLTF_VERTEX_FLOATS,
      );
    }
  }
  const indices = new Uint16Array(columns * rows * 6);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) {
      const a = j * (columns + 1) + i;
      const b = a + 1;
      const c = a + columns + 1;
      const d = c + 1;
      // Counter-clockwise seen from +y: x right, z toward the viewer
      indices.set([a, c, b, b, c, d], (j * columns + i) * 6);
    }
  }
  return {
    vertices,
    indices,
    vertexCount,
    indexCount: indices.length,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: { min: [-0.5, 0, -0.5], max: [0.5, 0, 0.5] },
    vertexAttributes: GLTF_VERTEX_ATTRIBUTES,
  };
}
