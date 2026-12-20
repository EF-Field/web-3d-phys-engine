import type { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.module.js';

export interface TriangleMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

/**
 * The surface a collision mesh needs: the drawn triangles reduced until the surface would stray
 * more than `tolerance` (the mesh's units) from them. A drawn mesh carries detail no body can
 * feel — a scanned rock's centimetre triangles put tens of thousands of them under a standing
 * character, and every query of the character controller walks them all.
 *
 * Vertices split for the drawing (normals, UV seams, separate primitives) are welded first, or
 * the simplifier would keep every seam as a border it may not move.
 */
export function collisionMesh(
  simplifier: typeof MeshoptSimplifier,
  mesh: TriangleMesh,
  tolerance: number,
): TriangleMesh {
  const { positions, indices } = weld(mesh);
  const [reduced] = simplifier.simplify(indices, positions, 3, 0, tolerance, ['ErrorAbsolute']);
  return compact(positions, reduced);
}

/** One vertex per distinct position; the indices renumbered onto them. */
function weld({ positions, indices }: TriangleMesh): TriangleMesh {
  const count = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let size = 1;
  while (size < count * 2) size <<= 1;
  const table = new Int32Array(size).fill(-1);
  const remap = new Uint32Array(count);
  const welded = new Float32Array(positions.length);
  const weldedBits = new Uint32Array(welded.buffer);
  let unique = 0;
  for (let v = 0; v < count; v++) {
    const x = bits[v * 3];
    const y = bits[v * 3 + 1];
    const z = bits[v * 3 + 2];
    let slot =
      (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) & (size - 1);
    for (;;) {
      const at = table[slot];
      if (at < 0) {
        table[slot] = unique;
        welded[unique * 3] = positions[v * 3];
        welded[unique * 3 + 1] = positions[v * 3 + 1];
        welded[unique * 3 + 2] = positions[v * 3 + 2];
        remap[v] = unique++;
        break;
      }
      if (
        weldedBits[at * 3] === x &&
        weldedBits[at * 3 + 1] === y &&
        weldedBits[at * 3 + 2] === z
      ) {
        remap[v] = at;
        break;
      }
      slot = (slot + 1) & (size - 1);
    }
  }
  const out = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) out[i] = remap[indices[i]];
  return { positions: welded.slice(0, unique * 3), indices: out };
}

/** Only the vertices `indices` uses. */
function compact(positions: Float32Array, indices: Uint32Array): TriangleMesh {
  const remap = new Int32Array(positions.length / 3).fill(-1);
  const kept: number[] = [];
  const out = new Uint32Array(indices.length);
  for (let i = 0; i < indices.length; i++) {
    const v = indices[i];
    if (remap[v] < 0) {
      remap[v] = kept.length;
      kept.push(v);
    }
    out[i] = remap[v];
  }
  const compacted = new Float32Array(kept.length * 3);
  kept.forEach((v, i) => compacted.set(positions.subarray(v * 3, v * 3 + 3), i * 3));
  return { positions: compacted, indices: out };
}
