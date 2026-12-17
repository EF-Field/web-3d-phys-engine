import { mat3, quat } from 'gl-matrix';
import { type FilledCells, fillCells } from './cells';
import { clusterCells } from './clusters';
import { packSrgb } from './color';
import type { ShardCut, ShardMesh, ShardPattern, ShardTexture } from './types';

// Cells a shard is made of: enough to tell its shape
const CELLS_PER_SHARD = 24;

/**
 * Cuts a model into boxes that together fill it (see ShardPattern), as many as `cut` makes of its
 * volume. The same model and cut give the same shards.
 */
export function shardPattern(
  meshes: readonly ShardMesh[],
  textures: readonly ShardTexture[],
  { size, most }: ShardCut,
): ShardPattern {
  const countOf = (volume: number) => Math.min(Math.max(Math.round(volume / size ** 3), 1), most);
  const cells = fillCells(meshes, textures, (volume) => CELLS_PER_SHARD * countOf(volume));
  let filled = 0;
  for (const share of cells.share) filled += share;
  const count = countOf(filled * cells.size ** 3);
  const random = seeded(count);
  const { owner, clusters } = clusterCells(cells, count, random);
  return boxesOf(cells, owner, clusters);
}

function seeded(seed: number): () => number {
  let state = (seed % 2147483646) + 1;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

// Each cluster as the box of its volume with its cells' middle and spread
function boxesOf(cells: FilledCells, owner: Int32Array, clusters: number): ShardPattern {
  const { size, points, share, nodes, colors } = cells;
  const { starts, members } = membersOf(owner, clusters);
  const out: ShardPattern = {
    count: 0,
    centers: new Float32Array(3 * clusters),
    rotations: new Float32Array(4 * clusters),
    halfExtents: new Float32Array(3 * clusters),
    volumes: new Float32Array(clusters),
    nodes: new Int32Array(clusters),
    colors: new Uint32Array(clusters),
  };
  const votes = new Map<number, number>();
  const rotation = quat.create();
  for (let cluster = 0; cluster < clusters; cluster++) {
    const from = starts[cluster];
    const to = starts[cluster + 1];
    if (from === to) continue;
    let weight = 0;
    const middle = [0, 0, 0];
    const color = [0, 0, 0];
    votes.clear();
    for (let m = from; m < to; m++) {
      const cell = members[m];
      weight += share[cell];
      for (let k = 0; k < 3; k++) {
        middle[k] += share[cell] * points[3 * cell + k];
        color[k] += colors[3 * cell + k];
      }
      votes.set(nodes[cell], (votes.get(nodes[cell]) ?? 0) + 1);
    }
    for (let k = 0; k < 3; k++) {
      middle[k] /= weight;
      color[k] /= to - from;
    }
    // Each cell has a spread of its own, so a flat or thin cluster keeps a thickness
    const own = (size * size) / 12;
    const spread = [own, 0, 0, 0, own, 0, 0, 0, own];
    for (let m = from; m < to; m++) {
      const cell = members[m];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) {
          spread[3 * i + j] +=
            (share[cell] *
              (points[3 * cell + i] - middle[i]) *
              (points[3 * cell + j] - middle[j])) /
            weight;
        }
      }
    }
    const extents = principalAxes(spread, rotation);
    const volume = weight * size ** 3;
    const fit = Math.cbrt(volume / (8 * extents[0] * extents[1] * extents[2]));
    const i = out.count++;
    out.centers.set(middle, 3 * i);
    out.rotations.set(rotation, 4 * i);
    for (let k = 0; k < 3; k++) out.halfExtents[3 * i + k] = extents[k] * fit;
    out.volumes[i] = volume;
    out.nodes[i] = [...votes].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    out.colors[i] = packSrgb(color[0], color[1], color[2]);
  }
  return {
    count: out.count,
    centers: out.centers.slice(0, 3 * out.count),
    rotations: out.rotations.slice(0, 4 * out.count),
    halfExtents: out.halfExtents.slice(0, 3 * out.count),
    volumes: out.volumes.slice(0, out.count),
    nodes: out.nodes.slice(0, out.count),
    colors: out.colors.slice(0, out.count),
  };
}

function membersOf(owner: Int32Array, clusters: number) {
  const starts = new Int32Array(clusters + 1);
  for (const cluster of owner) if (cluster >= 0) starts[cluster + 1]++;
  for (let i = 0; i < clusters; i++) starts[i + 1] += starts[i];
  const next = starts.slice();
  const members = new Int32Array(starts[clusters]);
  owner.forEach((cluster, cell) => {
    if (cluster >= 0) members[next[cluster]++] = cell;
  });
  return { starts, members };
}

/**
 * The axes a symmetric 3×3 spread (row-major) lies along, as the rotation from them into
 * `rotation`, and the half extents of the even box with that spread. Jacobi's rotations.
 */
function principalAxes(a: number[], rotation: quat): [number, number, number] {
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 10; sweep++) {
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      const off = a[3 * p + q];
      if (Math.abs(off) < 1e-14) continue;
      const half = (a[4 * q] - a[4 * p]) / (2 * off);
      const t = (half < 0 ? -1 : 1) / (Math.abs(half) + Math.sqrt(half * half + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const x = a[3 * k + p];
        const y = a[3 * k + q];
        a[3 * k + p] = c * x - s * y;
        a[3 * k + q] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const x = a[3 * p + k];
        const y = a[3 * q + k];
        a[3 * p + k] = c * x - s * y;
        a[3 * q + k] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const x = v[3 * k + p];
        const y = v[3 * k + q];
        v[3 * k + p] = c * x - s * y;
        v[3 * k + q] = s * x + c * y;
      }
    }
  }
  // The axes are v's columns, which Jacobi's rotations keep right-handed
  const axes = mat3.fromValues(v[0], v[3], v[6], v[1], v[4], v[7], v[2], v[5], v[8]);
  quat.normalize(rotation, quat.fromMat3(rotation, axes));
  return [Math.sqrt(3 * a[0]), Math.sqrt(3 * a[4]), Math.sqrt(3 * a[8])];
}
