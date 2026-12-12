import { Physics } from '@physics';
import type { Vec3 } from '../core/geometry';
import type { Air } from './air';
import type { Push } from './momentum';

// What no law of the air gives it, and magic does (design: reaction/medium-forces): a force on
// all the air of a place, a drive that holds the air of a place at a velocity, and a sink that
// sends the air of a place far out into the atmosphere. Everything after (the projection,
// transport, the drag on what the air carries) is the air's own step.

// 1/s: how fast an attractor brings its layer's air to its speed
const ATTRACT_RATE = 8;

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
  | { kind: 'accelerate'; shape: Physics.Volume.Shape; acceleration: Vec3 }
  | { kind: 'attract'; center: Vec3; radius: number; height: number; speed: number }
  | { kind: 'damp'; shape: Physics.Volume.Shape; rate: number };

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

// Each cell the shape reaches, with the share of the cell it covers and the cell's center
function covered(
  air: Air,
  shape: Physics.Volume.Shape,
  visit: (cell: number, share: number, center: Vec3) => void,
): void {
  const cellVolume = air.cellSize ** 3;
  Physics.Grid.Uniform.covered(air, shape, (cell, volume, center) =>
    visit(cell, volume / cellVolume, center),
  );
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
        covered(air, force.shape, (c, share) => {
          for (let a = 0; a < 3; a++) acceleration[a * cells + c] += force.acceleration[a] * share;
        });
        break;
      case 'attract': {
        const { center, radius, height } = force;
        const layer: Physics.Volume.Cylinder = { kind: 'cylinder', base: center, radius, height };
        covered(air, layer, (c, share, at) => {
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
        covered(air, force.shape, (c, share) => {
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
 * A kick: the air within a shape gains `velocity` m/s at once, as the push of the momentum that
 * takes at `density` kg/m³.
 */
export function kickPush(shape: Physics.Volume.Shape, velocity: Vec3, density: number): Push {
  const mass = density * Physics.Volume.measure(shape);
  return { shape, impulse: [velocity[0] * mass, velocity[1] * mass, velocity[2] * mass] };
}
