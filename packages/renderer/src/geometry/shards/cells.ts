import { srgbToLinear } from './color';
import type { ShardMesh, ShardTexture } from './types';

/**
 * A model's inside as cells of a grid: those its surface passes through and those the outside
 * does not reach.
 */
export interface FilledCells {
  size: number;
  count: number;
  // The grid's cells along each axis, and per cell of it the filled one there (-1: none)
  grid: readonly [number, number, number];
  at: Int32Array;
  // The grid cell of each filled one
  index: Int32Array;
  // xyz each, metres: the middle of the surface in a surface cell, its own middle within
  points: Float32Array;
  // How much of the cell is the model's: a surface passes through the middle of its own
  share: Float32Array;
  nodes: Int32Array;
  // Linear rgb each; a cell within takes the nearest surface's, as it does its node
  colors: Float32Array;
}

// The outline is followed to this part of the model's largest side whatever the shards' size
const COARSE = 90;
// No grid larger than this, cells
const MOST = 24e6;

interface Grid {
  size: number;
  origin: readonly [number, number, number];
  cells: readonly [number, number, number];
}

const UNREACHED = 0;
const SURFACE = 1;
const OUTSIDE = 2;

/**
 * Fills `meshes` with about as many cells as `wanted` has for their volume (m³), and no coarser than
 * the outline needs.
 */
export function fillCells(
  meshes: readonly ShardMesh[],
  textures: readonly ShardTexture[],
  wanted: (volume: number) => number,
): FilledCells {
  const { low, high } = boundsOf(meshes);
  const side = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
  if (!(side > 0)) throw new Error('[shards] the model has no size');
  const coarseGrid = gridOver(low, high, side / COARSE);
  const coarse = new Uint8Array(cellsOf(coarseGrid));
  walk(meshes, coarseGrid, (cell) => (coarse[cell] = SURFACE));
  flood(coarse, coarseGrid);
  let volume = 0;
  for (const state of coarse) volume += state === OUTSIDE ? 0 : state === SURFACE ? 0.5 : 1;
  volume *= coarseGrid.size ** 3;

  const extent = (high[0] - low[0]) * (high[1] - low[1]) * (high[2] - low[2]);
  const size = Math.max(
    Math.min(coarseGrid.size, Math.cbrt(volume / wanted(volume))),
    Math.cbrt(extent / MOST),
  );
  const grid = gridOver(low, high, size);
  const [nx, ny, nz] = grid.cells;
  const state = new Uint8Array(cellsOf(grid));
  walk(meshes, grid, (cell) => (state[cell] = SURFACE));
  flood(state, grid);
  // Openings the fine cells let the outside in by are closed at the coarse ones' size
  for (let z = 0, cell = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++, cell++) {
        if (state[cell] !== OUTSIDE) continue;
        const at = cellAt(
          coarseGrid,
          grid.origin[0] + (x + 0.5) * size,
          grid.origin[1] + (y + 0.5) * size,
          grid.origin[2] + (z + 0.5) * size,
        );
        if (at >= 0 && coarse[at] === UNREACHED) state[cell] = UNREACHED;
      }
    }
  }
  dropApart(state, grid);

  const at = new Int32Array(state.length).fill(-1);
  let count = 0;
  for (let cell = 0; cell < state.length; cell++) if (state[cell] !== OUTSIDE) at[cell] = count++;
  const index = new Int32Array(count);
  const points = new Float32Array(3 * count);
  const share = new Float32Array(count);
  const nodes = new Int32Array(count).fill(-1);
  const colors = new Float32Array(3 * count);
  const samples = new Uint32Array(count);
  const texel: [number, number, number] = [0, 0, 0];
  walk(meshes, grid, (cell, mesh, x, y, z, u, v, node) => {
    const i = at[cell];
    samples[i]++;
    points[3 * i] += x;
    points[3 * i + 1] += y;
    points[3 * i + 2] += z;
    nodes[i] = node;
    texelAt(texel, mesh.texture === undefined ? undefined : textures[mesh.texture], u, v);
    for (let k = 0; k < 3; k++) colors[3 * i + k] += texel[k] * mesh.color[k];
  });

  // The surface's node and colour run inward from it, a cell at a time
  const queue = new Int32Array(count);
  let tail = 0;
  for (let cell = 0; cell < state.length; cell++) {
    const i = at[cell];
    if (i < 0) continue;
    index[i] = cell;
    if (samples[i] > 0) {
      share[i] = 0.5;
      for (let k = 0; k < 3; k++) {
        points[3 * i + k] /= samples[i];
        colors[3 * i + k] /= samples[i];
      }
      queue[tail++] = i;
    } else {
      share[i] = 1;
      points[3 * i] = grid.origin[0] + ((cell % nx) + 0.5) * size;
      points[3 * i + 1] = grid.origin[1] + ((Math.floor(cell / nx) % ny) + 0.5) * size;
      points[3 * i + 2] = grid.origin[2] + (Math.floor(cell / (nx * ny)) + 0.5) * size;
    }
  }
  const steps = [1, -1, nx, -nx, nx * ny, -nx * ny];
  for (let head = 0; head < tail; head++) {
    const from = queue[head];
    for (const step of steps) {
      const to = at[index[from] + step] ?? -1;
      if (to < 0 || nodes[to] >= 0) continue;
      nodes[to] = nodes[from];
      colors.copyWithin(3 * to, 3 * from, 3 * from + 3);
      queue[tail++] = to;
    }
  }
  return { size, count, grid: grid.cells, at, index, points, share, nodes, colors };
}

function boundsOf(meshes: readonly ShardMesh[]) {
  const low: [number, number, number] = [Infinity, Infinity, Infinity];
  const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const { positions, indices } of meshes) {
    for (const vertex of indices) {
      for (let k = 0; k < 3; k++) {
        const p = positions[3 * vertex + k];
        if (p < low[k]) low[k] = p;
        if (p > high[k]) high[k] = p;
      }
    }
  }
  return { low, high };
}

// Room around the model for the outside to run in
function gridOver(
  low: readonly [number, number, number],
  high: readonly [number, number, number],
  size: number,
): Grid {
  const cells = (k: 0 | 1 | 2) => Math.ceil((high[k] - low[k]) / size) + 4;
  return {
    size,
    origin: [low[0] - 1.5 * size, low[1] - 1.5 * size, low[2] - 1.5 * size],
    cells: [cells(0), cells(1), cells(2)],
  };
}

const cellsOf = ({ cells }: Grid) => cells[0] * cells[1] * cells[2];

function cellAt({ origin, size, cells }: Grid, x: number, y: number, z: number): number {
  const ix = Math.floor((x - origin[0]) / size);
  const iy = Math.floor((y - origin[1]) / size);
  const iz = Math.floor((z - origin[2]) / size);
  if (ix < 0 || iy < 0 || iz < 0 || ix >= cells[0] || iy >= cells[1] || iz >= cells[2]) return -1;
  return ix + cells[0] * (iy + cells[1] * iz);
}

// Every triangle sampled half a cell apart, so no cell it passes far into is missed
function walk(
  meshes: readonly ShardMesh[],
  grid: Grid,
  visit: (
    cell: number,
    mesh: ShardMesh,
    x: number,
    y: number,
    z: number,
    u: number,
    v: number,
    node: number,
  ) => void,
): void {
  const spacing = grid.size / 2;
  for (const mesh of meshes) {
    const { positions: p, uvs, indices, nodes } = mesh;
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = indices[t];
      const b = indices[t + 1];
      const c = indices[t + 2];
      const longest = Math.max(span(p, a, b), span(p, b, c), span(p, c, a));
      const steps = Math.max(1, Math.ceil(longest / spacing));
      for (let i = 0; i <= steps; i++) {
        for (let j = 0; j <= steps - i; j++) {
          const wb = i / steps;
          const wc = j / steps;
          const wa = 1 - wb - wc;
          const x = p[3 * a] * wa + p[3 * b] * wb + p[3 * c] * wc;
          const y = p[3 * a + 1] * wa + p[3 * b + 1] * wb + p[3 * c + 1] * wc;
          const z = p[3 * a + 2] * wa + p[3 * b + 2] * wb + p[3 * c + 2] * wc;
          const cell = cellAt(grid, x, y, z);
          if (cell < 0) continue;
          const u = uvs[2 * a] * wa + uvs[2 * b] * wb + uvs[2 * c] * wc;
          const v = uvs[2 * a + 1] * wa + uvs[2 * b + 1] * wb + uvs[2 * c + 1] * wc;
          const nearest = wa >= wb && wa >= wc ? a : wb >= wc ? b : c;
          visit(cell, mesh, x, y, z, u, v, nodes[nearest]);
        }
      }
    }
  }
}

function span(p: Float32Array, a: number, b: number): number {
  return Math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]);
}

// Marks what is reached from the grid's corner without crossing the surface
function flood(state: Uint8Array, grid: Grid): void {
  state[0] = OUTSIDE;
  spread(state, grid, [0], (cell) => {
    if (state[cell] !== UNREACHED) return false;
    state[cell] = OUTSIDE;
    return true;
  });
}

// Leaves out the inner cells no chain of cells joins to the surface, such as the middle of a hollow
// the fine cells let the outside into and the coarse ones close: nothing says which node carries them
function dropApart(state: Uint8Array, grid: Grid): void {
  const joined = new Uint8Array(state.length);
  const surface: number[] = [];
  for (let cell = 0; cell < state.length; cell++) {
    if (state[cell] !== SURFACE) continue;
    joined[cell] = 1;
    surface.push(cell);
  }
  spread(state, grid, surface, (cell) => {
    if (state[cell] !== UNREACHED || joined[cell]) return false;
    joined[cell] = 1;
    return true;
  });
  for (let cell = 0; cell < state.length; cell++) if (!joined[cell]) state[cell] = OUTSIDE;
}

// Goes from `seeds` to the six cells about each, on from those `take` says to
function spread(
  state: Uint8Array,
  { cells: [nx, ny, nz] }: Grid,
  seeds: readonly number[],
  take: (cell: number) => boolean,
): void {
  const queue = new Int32Array(state.length);
  queue.set(seeds);
  let tail = seeds.length;
  const reach = (cell: number) => {
    if (take(cell)) queue[tail++] = cell;
  };
  for (let head = 0; head < tail; head++) {
    const cell = queue[head];
    const x = cell % nx;
    const y = Math.floor(cell / nx) % ny;
    const z = Math.floor(cell / (nx * ny));
    if (x > 0) reach(cell - 1);
    if (x < nx - 1) reach(cell + 1);
    if (y > 0) reach(cell - nx);
    if (y < ny - 1) reach(cell + nx);
    if (z > 0) reach(cell - nx * ny);
    if (z < nz - 1) reach(cell + nx * ny);
  }
}

function texelAt(
  out: [number, number, number],
  texture: ShardTexture | undefined,
  u: number,
  v: number,
): void {
  if (!texture) {
    out[0] = out[1] = out[2] = 1;
    return;
  }
  const { width, height, data } = texture;
  const x = Math.min(width - 1, Math.floor((u - Math.floor(u)) * width));
  const y = Math.min(height - 1, Math.floor((v - Math.floor(v)) * height));
  const at = 4 * (y * width + x);
  for (let k = 0; k < 3; k++) out[k] = srgbToLinear(data[at + k]);
}
