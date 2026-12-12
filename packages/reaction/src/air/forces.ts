import type { Box, Vec3 } from '../core/geometry';
import type { Air } from './air';
import type { Push } from './momentum';

// What no law of the air gives it, and magic does (design: reaction/medium-forces): a force on
// all the air of a place, a drive that holds the air of a place at a velocity, and a sink that
// sends the air of a place far out into the atmosphere. Everything after (the projection,
// transport, the drag on what the air carries) is the air's own step.

// 1/s: how fast an attractor brings its layer's air to its speed
const ATTRACT_RATE = 8;

/** Where a force acts, metres: a ball, an upright cylinder standing on `base`, or a box. */
export type ForceShape =
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'column'; base: Vec3; radius: number; height: number }
  | { kind: 'box'; box: Box };

/**
 * A force on the air held for as long as it is listed:
 * - `accelerate`: the air within the shape gains `acceleration` m/s² (a force per unit mass,
 *   like gravity's);
 * - `attract`: the air of a layer `height` thick standing on `center`, within `radius` of its
 *   axis, is driven in toward the axis at `speed` m/s along the layer, and sent away as it
 *   converges there (what is sent away leaves the grid as through its open boundary), so the
 *   flow the drive makes is one the air can hold: it comes in from all around along the layer;
 * - `damp`: the air's motion within the shape dies away at `rate` per second.
 */
export type MediumForce =
  | { kind: 'accelerate'; shape: ForceShape; acceleration: Vec3 }
  | { kind: 'attract'; center: Vec3; radius: number; height: number; speed: number }
  | { kind: 'damp'; shape: ForceShape; rate: number };

/**
 * The forces as each cell feels them: m/s² by axis (axis a of cell c at `a·cells + c`); the
 * rate (1/s) its air is brought toward a velocity, and that velocity times the rate by axis (a
 * damping drives toward rest); the share of itself a cell sends away per second; and the
 * fastest (m/s) the forces themselves drive the air (what a step must be sized for).
 */
export interface CellForces {
  acceleration: Float64Array;
  relax: Float64Array;
  drive: Float64Array;
  sink: Float64Array;
  speed: number;
}

// Points per axis a cell is sampled at to find how much of it a shape covers
const SAMPLES = 2;

function inside(shape: ForceShape, p: Vec3): boolean {
  switch (shape.kind) {
    case 'sphere': {
      const [cx, cy, cz] = shape.center;
      return (p[0] - cx) ** 2 + (p[1] - cy) ** 2 + (p[2] - cz) ** 2 <= shape.radius ** 2;
    }
    case 'column': {
      const [bx, by, bz] = shape.base;
      return (
        p[1] >= by &&
        p[1] <= by + shape.height &&
        (p[0] - bx) ** 2 + (p[2] - bz) ** 2 <= shape.radius ** 2
      );
    }
    case 'box': {
      const { center, size } = shape.box;
      return [0, 1, 2].every((k) => Math.abs(p[k] - center[k]) <= size[k] / 2);
    }
  }
}

function bounds(shape: ForceShape): { min: Vec3; max: Vec3 } {
  switch (shape.kind) {
    case 'sphere': {
      const { center: c, radius: r } = shape;
      return { min: [c[0] - r, c[1] - r, c[2] - r], max: [c[0] + r, c[1] + r, c[2] + r] };
    }
    case 'column': {
      const { base: b, radius: r, height } = shape;
      return { min: [b[0] - r, b[1], b[2] - r], max: [b[0] + r, b[1] + height, b[2] + r] };
    }
    case 'box': {
      const { center: c, size: s } = shape.box;
      return {
        min: [c[0] - s[0] / 2, c[1] - s[1] / 2, c[2] - s[2] / 2],
        max: [c[0] + s[0] / 2, c[1] + s[1] / 2, c[2] + s[2] / 2],
      };
    }
  }
}

/** Each cell the shape reaches, with the share of the cell it covers and the cell's center. */
function forEachCovered(
  air: Air,
  shape: ForceShape,
  visit: (cell: number, share: number, center: Vec3) => void,
): void {
  const { nx, ny, nz, cellSize: h, origin } = air;
  const { min, max } = bounds(shape);
  const range = (k: number, n: number) => [
    Math.max(0, Math.floor((min[k] - origin[k]) / h)),
    Math.min(n - 1, Math.floor((max[k] - origin[k]) / h)),
  ];
  const [x0, x1] = range(0, nx);
  const [y0, y1] = range(1, ny);
  const [z0, z1] = range(2, nz);
  const point: Vec3 = [0, 0, 0];
  for (let z = z0; z <= z1; z++) {
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        let hits = 0;
        for (let i = 0; i < SAMPLES ** 3; i++) {
          const sx = i % SAMPLES;
          const sy = Math.floor(i / SAMPLES) % SAMPLES;
          const sz = Math.floor(i / SAMPLES ** 2);
          point[0] = origin[0] + (x + (sx + 0.5) / SAMPLES) * h;
          point[1] = origin[1] + (y + (sy + 0.5) / SAMPLES) * h;
          point[2] = origin[2] + (z + (sz + 0.5) / SAMPLES) * h;
          if (inside(shape, point)) hits++;
        }
        if (hits === 0) continue;
        visit(x + nx * (y + ny * z), hits / SAMPLES ** 3, [
          origin[0] + (x + 0.5) * h,
          origin[1] + (y + 0.5) * h,
          origin[2] + (z + 0.5) * h,
        ]);
      }
    }
  }
}

/**
 * The forces on each cell. An attractor drives its layer in at `speed` toward its axis and
 * sends away speed / ρ of a cell's air a second at ρ from the axis (ρ no less than a cell): the
 * inflow through every cylinder of the layer within the radius, 2π·ρ·height·speed, is then what
 * the layer inside it sends away, so the driven flow converges nowhere. Undefined when nothing
 * acts.
 */
export function gatherForces(air: Air, forces: readonly MediumForce[]): CellForces | undefined {
  if (forces.length === 0) return undefined;
  const { cells, cellSize } = air;
  const acceleration = new Float64Array(3 * cells);
  const relax = new Float64Array(cells);
  const drive = new Float64Array(3 * cells);
  const sink = new Float64Array(cells);
  let speed = 0;
  for (const force of forces) {
    switch (force.kind) {
      case 'accelerate':
        forEachCovered(air, force.shape, (c, share) => {
          for (let a = 0; a < 3; a++) acceleration[a * cells + c] += force.acceleration[a] * share;
        });
        break;
      case 'attract': {
        const { center, radius, height } = force;
        const layer: ForceShape = { kind: 'column', base: center, radius, height };
        forEachCovered(air, layer, (c, share, at) => {
          const dx = at[0] - center[0];
          const dz = at[2] - center[2];
          const rho = Math.hypot(dx, dz);
          const reach = Math.max(rho, cellSize);
          // Inward along the layer, slowing to rest on the axis
          const inward = (force.speed * Math.min(1, rho / cellSize)) / Math.max(rho, 1e-9);
          const rate = ATTRACT_RATE * share;
          relax[c] += rate;
          drive[c] -= rate * inward * dx;
          drive[2 * cells + c] -= rate * inward * dz;
          sink[c] += (force.speed / reach) * share;
        });
        speed = Math.max(speed, force.speed);
        break;
      }
      case 'damp':
        forEachCovered(air, force.shape, (c, share) => {
          relax[c] += force.rate * share;
        });
        break;
    }
  }
  return { acceleration, relax, drive, sink, speed };
}

/**
 * The fastest the forces can drive the air over `time` seconds beyond what its velocities
 * show: the attractors' inflow and what the accelerations add over that time.
 */
export function forcedSpeed(air: Air, forces: CellForces, time: number): number {
  const { acceleration } = forces;
  let fastest = 0;
  for (let c = 0; c < air.cells; c++) {
    const a = Math.hypot(
      acceleration[c],
      acceleration[air.cells + c],
      acceleration[2 * air.cells + c],
    );
    fastest = Math.max(fastest, a);
  }
  return forces.speed + fastest * time;
}

/**
 * The attractors' step: each cell sends away 1 − e^(−sink·dt) of all it holds (never more than
 * it holds), booked as gone out through the boundary to the atmosphere far off.
 */
export function sinkAir(air: Air, forces: CellForces, dt: number): void {
  const { cells, gases, ledger } = air;
  for (let c = 0; c < cells; c++) {
    const rate = forces.sink[c];
    if (!(rate > 0)) continue;
    const gone = 1 - Math.exp(-rate * dt);
    for (const s of gases) {
      const i = s * cells + c;
      const mass = (air.masses[i] + air.condensed[i]) * gone;
      air.masses[i] -= air.masses[i] * gone;
      air.condensed[i] -= air.condensed[i] * gone;
      ledger.boundary[s] -= mass;
    }
    const enthalpy = (air.enthalpy[c] + air.condensedEnthalpy[c]) * gone;
    air.enthalpy[c] -= air.enthalpy[c] * gone;
    air.condensedEnthalpy[c] -= air.condensedEnthalpy[c] * gone;
    ledger.boundaryEnthalpy -= enthalpy;
  }
}

/**
 * The accelerations and the drives on the faces between cells: a face takes the mean of the two
 * cells it parts, gains a·dt and then relaxes toward the drive's velocity by e^(−rate·dt). The
 * boundary's faces are the walls' and the atmosphere's.
 */
export function forceFaces(air: Air, forces: CellForces, dt: number): void {
  const { nx, ny, nz, cells } = air;
  const { acceleration, relax, drive } = forces;
  const apply = (field: Float64Array, face: number, a: number, b: number, axis: number) => {
    const moved =
      field[face] + 0.5 * (acceleration[axis * cells + a] + acceleration[axis * cells + b]) * dt;
    const rate = 0.5 * (relax[a] + relax[b]);
    if (!(rate > 0)) {
      field[face] = moved;
      return;
    }
    const target = (0.5 * (drive[axis * cells + a] + drive[axis * cells + b])) / rate;
    field[face] = target + (moved - target) * Math.exp(-rate * dt);
  };
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const c = x + nx * (y + ny * z);
        if (x + 1 < nx) apply(air.u, x + 1 + (nx + 1) * (y + ny * z), c, c + 1, 0);
        if (y + 1 < ny) apply(air.v, x + nx * (y + 1 + (ny + 1) * z), c, c + nx, 1);
        if (z + 1 < nz) apply(air.w, x + nx * (y + ny * (z + 1)), c, c + nx * ny, 2);
      }
    }
  }
}

/**
 * A kick: the air within a box gains `velocity` m/s at once, as the push of the momentum that
 * takes at `density` kg/m³.
 */
export function kickPush(box: Box, velocity: Vec3, density: number): Push {
  const mass = density * box.size[0] * box.size[1] * box.size[2];
  return {
    box,
    impulse: [velocity[0] * mass, velocity[1] * mass, velocity[2] * mass],
  };
}
