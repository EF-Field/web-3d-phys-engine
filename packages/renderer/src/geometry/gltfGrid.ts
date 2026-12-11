import type { GeometryData } from './GeometryFactory';

// The glTF vertex layout (pipeline/vertexLayouts createGltfVertexBufferLayout), in floats
const GLTF_VERTEX_FLOATS = 26;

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
    vertexAttributes: 0x01 | 0x02 | 0x04 | 0x40 | 0x08 | 0x10 | 0x80,
  };
}

/**
 * NDC [-1, 1] XY screen-aligned quad grid (v=0 at top edge y=+1, v=1 at bottom edge y=-1)
 * in the standard 26-float glTF vertex layout, optionally filtered by a row-major `mask`.
 */
export function createGltfScreenGrid(
  columns: number,
  rows: number,
  mask?: readonly number[],
): GeometryData {
  const cols = Math.max(1, Math.floor(columns));
  const rowCount = Math.max(1, Math.floor(rows));
  const hasMask = mask !== undefined && mask.length === cols * rowCount;
  const verts: number[] = [];
  const indices: number[] = [];
  let vBase = 0;

  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < cols; c++) {
      if (hasMask && !mask[r * cols + c]) continue;
      const u0 = c / cols;
      const u1 = (c + 1) / cols;
      const v0 = r / rowCount;
      const v1 = (r + 1) / rowCount;
      const x0 = u0 * 2 - 1;
      const x1 = u1 * 2 - 1;
      const yTop = 1 - v0 * 2;
      const yBot = 1 - v1 * 2;
      // position, normal, uv0, uv1, color, joints (zero bits), weights ([1,0,0,0]), tangent
      const push = (x: number, y: number, u: number, v: number) => {
        verts.push(
          x, y, 0,
          0, 0, 1,
          u, v,
          u, v,
          1, 1, 1, 1,
          0, 0, 0, 0,
          1, 0, 0, 0,
          1, 0, 0, 1,
        );
      };
      push(x0, yBot, u0, v1);
      push(x1, yBot, u1, v1);
      push(x1, yTop, u1, v0);
      push(x0, yTop, u0, v0);
      indices.push(vBase, vBase + 1, vBase + 2, vBase, vBase + 2, vBase + 3);
      vBase += 4;
    }
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices),
    vertexCount: vBase,
    indexCount: indices.length,
    vertexFormat: 'gltf',
    primitiveType: 'triangle-list',
    bounds: { min: [-1, -1, 0], max: [1, 1, 0] },
    vertexAttributes: 0x01 | 0x02 | 0x04 | 0x40 | 0x08 | 0x10 | 0x80,
  };
}
