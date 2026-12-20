import { MeshoptSimplifier } from 'meshoptimizer/meshopt_simplifier.module.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { collisionMesh } from '../collisionMesh';

// An n × n grid of quads over [0, 1]², every quad with its own four vertices (split as a drawn
// mesh's seams split them), lifted by `height`
function grid(n: number, height: (x: number, z: number) => number) {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const base = positions.length / 3;
      for (const [di, dj] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ]) {
        const x = (i + di) / n;
        const z = (j + dj) / n;
        positions.push(x, height(x, z), z);
      }
      indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

describe('collisionMesh', () => {
  beforeAll(() => MeshoptSimplifier.ready);

  it('reduces a dense flat surface to a handful of triangles', () => {
    const mesh = collisionMesh(
      MeshoptSimplifier,
      grid(64, () => 0),
      0.001,
    );
    expect(mesh.indices.length / 3).toBeLessThanOrEqual(8);
    expect(mesh.positions.length / 3).toBeLessThanOrEqual(8);
    for (let i = 1; i < mesh.positions.length; i += 3) expect(mesh.positions[i]).toBe(0);
  });

  it('keeps the shape a body can feel', () => {
    const bump = (x: number, z: number) => 0.2 * Math.exp(-((x - 0.5) ** 2 + (z - 0.5) ** 2) * 20);
    const mesh = collisionMesh(MeshoptSimplifier, grid(64, bump), 0.005);
    expect(mesh.indices.length / 3).toBeLessThan((64 * 64 * 2) / 4);
    const top = Math.max(...mesh.positions.filter((_, i) => i % 3 === 1));
    expect(top).toBeGreaterThan(0.2 - 0.005);
  });
});
