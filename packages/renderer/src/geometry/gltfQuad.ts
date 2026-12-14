import type { GeometryData } from './GeometryFactory';
import { GLTF_VERTEX_FLOATS, GLTF_VERTEX_ATTRIBUTES } from './gltfVertex';

/**
 * The unit square in the xy plane, centred on the origin, facing +z, in the glTF vertex layout
 * instanced glTF-family shaders take: texcoord 0 runs from (0, 0) at the top left to (1, 1).
 */
export function createGltfQuad(): GeometryData {
  const corners = [
    [-0.5, 0.5],
    [0.5, 0.5],
    [0.5, -0.5],
    [-0.5, -0.5],
  ];
  const vertices = new Float32Array(corners.length * GLTF_VERTEX_FLOATS);
  corners.forEach(([x, y], i) => {
    // position, normal, uv0, uv1, color, joints (zero bits), weights, tangent
    vertices.set(
      [x, y, 0, 0, 0, 1, x + 0.5, 0.5 - y, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1],
      i * GLTF_VERTEX_FLOATS,
    );
  });
  return {
    vertices,
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
    vertexCount: corners.length,
    indexCount: 6,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: { min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] },
    vertexAttributes: GLTF_VERTEX_ATTRIBUTES,
  };
}
