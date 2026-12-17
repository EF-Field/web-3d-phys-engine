import type { FilledCells } from './cells';

// How often the clusters are drawn anew about their middles: they are even by then
const ROUNDS = 5;

/**
 * Cuts the filled cells into at most `count` clusters of about one size, each of cells that
 * touch: the cluster of each cell, -1 for one left out (a speck, when there are more separate
 * parts than clusters).
 */
export function clusterCells(
  cells: FilledCells,
  count: number,
  random: () => number,
): { owner: Int32Array; clusters: number } {
  const { points } = cells;
  const steps = neighbours(cells);
  const seeds = seedCells(cells, steps, count, random);
  const clusters = seeds.length;
  const middles = new Float32Array(3 * clusters);
  seeds.forEach((cell, i) => middles.set(points.subarray(3 * cell, 3 * cell + 3), 3 * i));

  const owner = new Int32Array(cells.count);
  // As precise as the distances are worked out: were one rounded up here, two clusters as far from
  // a cell would each be nearer than the other and take it in turns for ever
  const nearest = new Float64Array(cells.count);
  const sums = new Float64Array(4 * clusters);
  for (let round = 0; round < ROUNDS; round++) {
    spread(cells, steps, seeds, middles, owner, nearest);
    if (round === ROUNDS - 1) break;
    sums.fill(0);
    for (let cell = 0; cell < cells.count; cell++) {
      const i = owner[cell];
      if (i < 0) continue;
      for (let k = 0; k < 3; k++) sums[4 * i + k] += points[3 * cell + k];
      sums[4 * i + 3]++;
    }
    for (let i = 0; i < clusters; i++) {
      if (sums[4 * i + 3] === 0) continue;
      for (let k = 0; k < 3; k++) middles[3 * i + k] = sums[4 * i + k] / sums[4 * i + 3];
    }
    // Each grows again from its cell nearest its new middle
    const best = new Float64Array(clusters).fill(Infinity);
    for (let cell = 0; cell < cells.count; cell++) {
      const i = owner[cell];
      if (i < 0) continue;
      const d = distance(points, cell, middles, i);
      if (d < best[i]) {
        best[i] = d;
        seeds[i] = cell;
      }
    }
  }
  return { owner, clusters };
}

// The grid's steps to the 26 cells around one
function neighbours({ grid: [nx, ny] }: FilledCells): number[] {
  const steps: number[] = [];
  for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) if (x || y || z) steps.push(x + nx * (y + ny * z));
    }
  }
  return steps;
}

// A cell for each cluster to grow from: one in every separate part, the largest first, and the
// rest anywhere, so a part has them by its size
function seedCells(
  { count: cells, index, at }: FilledCells,
  steps: readonly number[],
  count: number,
  random: () => number,
): number[] {
  const seen = new Uint8Array(cells);
  const queue = new Int32Array(cells);
  const parts: { seed: number; size: number }[] = [];
  for (let start = 0; start < cells; start++) {
    if (seen[start]) continue;
    let tail = 1;
    queue[0] = start;
    seen[start] = 1;
    for (let head = 0; head < tail; head++) {
      for (const step of steps) {
        const to = at[index[queue[head]] + step] ?? -1;
        if (to < 0 || seen[to]) continue;
        seen[to] = 1;
        queue[tail++] = to;
      }
    }
    parts.push({ seed: queue[Math.floor(random() * tail)], size: tail });
  }
  parts.sort((a, b) => b.size - a.size);
  const seeds = new Set(parts.slice(0, count).map((part) => part.seed));
  const wanted = Math.min(count, cells);
  while (seeds.size < wanted) seeds.add(Math.floor(random() * cells));
  return [...seeds];
}

// Gives each cell to the cluster whose middle is nearest of those that reach it
function spread(
  { index, at, points }: FilledCells,
  steps: readonly number[],
  seeds: readonly number[],
  middles: Float32Array,
  owner: Int32Array,
  nearest: Float64Array,
): void {
  owner.fill(-1);
  nearest.fill(Infinity);
  let front: number[] = [];
  seeds.forEach((cell, i) => {
    owner[cell] = i;
    nearest[cell] = distance(points, cell, middles, i);
    front.push(cell);
  });
  while (front.length > 0) {
    const next: number[] = [];
    for (const from of front) {
      const i = owner[from];
      for (const step of steps) {
        const to = at[index[from] + step] ?? -1;
        if (to < 0 || owner[to] === i) continue;
        const d = distance(points, to, middles, i);
        if (d >= nearest[to]) continue;
        owner[to] = i;
        nearest[to] = d;
        next.push(to);
      }
    }
    front = next;
  }
}

function distance(points: Float32Array, cell: number, middles: Float32Array, i: number): number {
  const x = points[3 * cell] - middles[3 * i];
  const y = points[3 * cell + 1] - middles[3 * i + 1];
  const z = points[3 * cell + 2] - middles[3 * i + 2];
  return x * x + y * y + z * z;
}
