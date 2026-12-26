import type { GeometryData } from './GeometryFactory';

/**
 * `geometry` with the triangles `kept` names alone (indices of its triangles, in the order they
 * are drawn): the same vertices and morph targets, so every vertex index stays what it was.
 */
export function geometryTriangles(geometry: GeometryData, kept: ArrayLike<number>): GeometryData {
  const Indices = geometry.indices.constructor as Uint16ArrayConstructor | Uint32ArrayConstructor;
  const indices = new Indices(kept.length * 3);
  for (let i = 0; i < kept.length; i++) {
    const from = kept[i] * 3;
    indices[i * 3] = geometry.indices[from];
    indices[i * 3 + 1] = geometry.indices[from + 1];
    indices[i * 3 + 2] = geometry.indices[from + 2];
  }
  return { ...geometry, indices, indexCount: indices.length };
}
