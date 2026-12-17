import { cellCount, type Grid } from './grid';

// Share of the stability bound a sub-step takes
const SAFETY = 0.5;
// A cell gives up this share of what it holds at most. A hair under all of it, so that the
// rounded volumes of its four faces cannot sum past what is there and leave a negative depth
const DRAIN = 1 - 1e-12;

export interface PipeParams {
  // m/s²
  gravity: number;
  // m²/s, kinematic viscosity of the liquid
  viscosity: number;
  // Drag of the bed on a fast flow, as a share of the flow's dynamic pressure: of the order
  // of 0.01 for a rough floor
  roughness: number;
}

/**
 * The flow through the faces of a grid: each cell's east face (shared with the cell at x + 1)
 * and north face (shared with the cell at y + 1). Faces on the closed edge stay at zero.
 */
export interface PipeFlow {
  // m/s through the face, positive east / north
  east: Float64Array;
  north: Float64Array;
  // m³ that crossed the face in the last step, positive east / north
  volumeEast: Float64Array;
  volumeNorth: Float64Array;
  // Share of its outflow each cell could supply in the last step
  supply: Float64Array;
}

export function createPipeFlow(grid: Grid): PipeFlow {
  const count = cellCount(grid);
  return {
    east: new Float64Array(count),
    north: new Float64Array(count),
    volumeEast: new Float64Array(count),
    volumeNorth: new Float64Array(count),
    supply: new Float64Array(count),
  };
}

/**
 * The velocity through one face after `dt`, and the volume it carries. The liquid in the face
 * is a column pushed by the difference of the two surfaces and held back by the bed:
 *
 *   du/dt = −g·Δsurface/cellSize − (3ν/d² + roughness·|u|/d)·u
 *
 * with `d` the depth over the sill between the two cells. The first drag term is the viscous
 * drag of a thin layer on a no-slip bed (its depth-averaged velocity under a steady push is
 * g·d²·slope/3ν), the second the turbulent drag of a deep fast one. The drag is taken
 * implicitly: a film has no inertia to speak of, and creeps at the steady velocity whatever
 * the step.
 */
function faceVelocity(
  velocity: number,
  bedA: number,
  depthA: number,
  bedB: number,
  depthB: number,
  params: PipeParams,
  cellSize: number,
  dt: number,
): number {
  const surfaceA = bedA + depthA;
  const surfaceB = bedB + depthB;
  const sill = Math.max(bedA, bedB);
  const depth = Math.max(surfaceA, surfaceB) - sill;
  // Nothing stands above the sill: the face is dry
  if (!(depth > 0)) return 0;
  const pushed = velocity + (dt * params.gravity * (surfaceA - surfaceB)) / cellSize;
  const drag =
    (3 * params.viscosity) / (depth * depth) + (params.roughness * Math.abs(velocity)) / depth;
  return pushed / (1 + dt * drag);
}

/** m³ a face carries in `dt`: the velocity times the cross-section the giving cell has over the sill. */
function faceVolume(
  velocity: number,
  bedA: number,
  depthA: number,
  bedB: number,
  depthB: number,
  cellSize: number,
  dt: number,
): number {
  const sill = Math.max(bedA, bedB);
  const giving = velocity > 0 ? bedA + depthA : bedB + depthB;
  return velocity * dt * cellSize * Math.max(0, giving - sill);
}

/**
 * s: the longest stable step. Surface waves travel at √(g·depth), and the explicit exchange of
 * velocity and depth on a 2D grid holds up to `cellSize / √(2·g·depth)` of the deepest cell.
 */
export function pipeStableStep(grid: Grid, depth: Float64Array, gravity: number): number {
  let deepest = 0;
  for (let i = 0; i < depth.length; i++) deepest = Math.max(deepest, depth[i]);
  return deepest > 0 ? grid.cellSize / Math.sqrt(2 * gravity * deepest) : Infinity;
}

/**
 * One step of shallow flow over a bed, by virtual pipes: the liquid of neighbouring cells is
 * joined through their shared face, and each face keeps a velocity that the difference of the
 * two surfaces accelerates. Writes the face velocities and the volume that crosses each face
 * in `dt` into `flow`; `depth` (m of liquid over `bed`, m) is not changed. `applyPipeFlow`
 * moves the volumes.
 *
 * Three passes, each node-parallel: face velocities and the volumes they would carry; each
 * cell's supply (the share of its outflow it holds enough liquid for); the volumes scaled by
 * the giving cell's supply. What crosses a face leaves one cell and enters the other, so
 * volume is conserved; no cell gives more than it has, so no depth goes negative.
 */
export function pipeStep(
  grid: Grid,
  bed: Float64Array,
  depth: Float64Array,
  flow: PipeFlow,
  params: PipeParams,
  dt: number,
): void {
  const { width, height, cellSize } = grid;
  const { east, north, volumeEast, volumeNorth, supply } = flow;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      if (x < width - 1) {
        const j = i + 1;
        const u = faceVelocity(east[i], bed[i], depth[i], bed[j], depth[j], params, cellSize, dt);
        east[i] = u;
        volumeEast[i] = faceVolume(u, bed[i], depth[i], bed[j], depth[j], cellSize, dt);
      }
      if (y < height - 1) {
        const j = i + width;
        const u = faceVelocity(north[i], bed[i], depth[i], bed[j], depth[j], params, cellSize, dt);
        north[i] = u;
        volumeNorth[i] = faceVolume(u, bed[i], depth[i], bed[j], depth[j], cellSize, dt);
      }
    }
  }

  const cellArea = cellSize * cellSize;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      let out = Math.max(0, volumeEast[i]) + Math.max(0, volumeNorth[i]);
      if (x > 0) out += Math.max(0, -volumeEast[i - 1]);
      if (y > 0) out += Math.max(0, -volumeNorth[i - width]);
      const held = depth[i] * cellArea * DRAIN;
      supply[i] = out > held ? held / out : 1;
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      if (x < width - 1) {
        const share = supply[volumeEast[i] > 0 ? i : i + 1];
        volumeEast[i] *= share;
        east[i] *= share;
      }
      if (y < height - 1) {
        const share = supply[volumeNorth[i] > 0 ? i : i + width];
        volumeNorth[i] *= share;
        north[i] *= share;
      }
    }
  }
}

/** The depth after the volumes of the last `pipeStep` have crossed their faces, into `next`. */
export function applyPipeFlow(
  grid: Grid,
  depth: Float64Array,
  flow: PipeFlow,
  next: Float64Array,
): void {
  const { width, height, cellSize } = grid;
  const { volumeEast, volumeNorth } = flow;
  const cellArea = cellSize * cellSize;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      // What leaves is taken first: a cell's outflow fits what it held, its inflow comes on top
      let volume = depth[i] * cellArea;
      let inflow = 0;
      if (volumeEast[i] > 0) volume -= volumeEast[i];
      else inflow -= volumeEast[i];
      if (volumeNorth[i] > 0) volume -= volumeNorth[i];
      else inflow -= volumeNorth[i];
      if (x > 0) {
        if (volumeEast[i - 1] < 0) volume += volumeEast[i - 1];
        else inflow += volumeEast[i - 1];
      }
      if (y > 0) {
        if (volumeNorth[i - width] < 0) volume += volumeNorth[i - width];
        else inflow += volumeNorth[i - width];
      }
      next[i] = (volume + inflow) / cellArea;
    }
  }
}

/**
 * How long the next sub-step of a step with `remaining` seconds left is, under a stability
 * `bound`: the rest is cut into equal parts. A step that took the bound each time and a short
 * remainder at the end would modulate the step length periodically, and the exchange of
 * velocity and depth, which keeps a wave's energy only at a steady step, would pump the
 * shortest waves.
 */
export function evenStep(remaining: number, bound: number): number {
  return remaining / Math.max(1, Math.ceil(remaining / bound));
}

/**
 * The steps a frame takes of the time it owes, even and within a stability `bound`, at most
 * `most`, and what stays owed. Steps that take all of it leave exactly none: a remainder of
 * rounding would be a step of its own in a frame that is owed nothing more, and what is divided
 * by its length (a projection's expansion) would have no bound.
 */
export function owedSteps(
  owed: number,
  bound: number,
  most: number,
): { steps: number; dt: number; owed: number } {
  const dt = evenStep(owed, bound);
  if (!(dt > 0)) return { steps: 0, dt: 0, owed };
  const needed = Math.round(owed / dt);
  if (needed <= most) return { steps: needed, dt, owed: 0 };
  return { steps: most, dt, owed: owed - most * dt };
}

/**
 * Let the liquid flow for `dt`, in even sub-steps within the stability bound of the depth each
 * starts from. `depth` is advanced in place; `scratch` is a field of the same size.
 */
export function flowLiquid(
  grid: Grid,
  bed: Float64Array,
  depth: Float64Array,
  flow: PipeFlow,
  params: PipeParams,
  dt: number,
  scratch: Float64Array,
): number {
  let steps = 0;
  let remaining = dt;
  while (remaining > 0) {
    const h = evenStep(remaining, SAFETY * pipeStableStep(grid, depth, params.gravity));
    pipeStep(grid, bed, depth, flow, params, h);
    applyPipeFlow(grid, depth, flow, scratch);
    depth.set(scratch);
    // The last part is the whole of what is left: no remainder of rounding to step again
    remaining = h < remaining ? remaining - h : 0;
    steps++;
  }
  return steps;
}
