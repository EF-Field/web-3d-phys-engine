import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import { sweptVortex, VORTEX_END, vortexEnergy, vortexTurning } from '../vortex';
import type { VortexInput } from './protocol';

// m/s: the air speed at which what a vortex moves is too slow to reckon
const VORTEX_FAINT = 0.05;

/**
 * A vortex as the props take it this call (VortexInput), its rungs placed in the world: what its
 * air is worked out from (lines), the box beyond which it is too slow to reckon, and what no air
 * of it is faster than, world units a second.
 */
export interface VortexRibbon {
  unit: number;
  root: number[];
  tip: number[];
  first: number;
  count: number;
  low: vec3;
  high: vec3;
  bound: number;
}

interface VortexLine {
  from: Float64Array;
  to: Float64Array;
  // World units² a second, turning right-handed about from → to; world units
  circulation: number;
  core: number;
}

/**
 * The air of the vortices the blades have shed (VortexComponent, sent each call as they are now):
 * of each swing's, the one loop its frames' loops leave between them (sweptVortex) — the rung it
 * started at, its two trails off the blade's ends and the rung it ended at — turning with what
 * of it is finer than the cells of the grid that carries the air (vortexTurning). One gone still
 * moves nothing.
 */
export class ShedVortices {
  ribbons: VortexRibbon[] = [];
  private lines: VortexLine[] = [];
  private fastest = 0;
  private shed: readonly VortexInput[] = [];
  // World units: the cells of the grid that carries the air, none without one
  private cell = Infinity;

  /** Takes the vortices as they are now. */
  take(shed: readonly VortexInput[]): void {
    this.shed = shed;
    this.lay();
  }

  /** The air is carried by a grid of cells `cell` world units wide. */
  carried(cell: number): void {
    if (cell === this.cell) return;
    this.cell = cell;
    this.lay();
  }

  /** Grows `box` (GroundBox) to hold the ground under every vortex's air. */
  cover(box: number[]): void {
    for (const { low, high } of this.ribbons) {
      box[0] = Math.min(box[0], low[0]);
      box[1] = Math.min(box[1], low[2]);
      box[2] = Math.max(box[2], high[0]);
      box[3] = Math.max(box[3], high[2]);
    }
  }

  /** Adds to `out` the air velocity (world units a second) of the vortices at `point`. */
  addVelocity(out: vec3, point: ArrayLike<number>): vec3 {
    const { lines } = this;
    for (const ribbon of this.ribbons) {
      if (!within(ribbon, point)) continue;
      for (let i = ribbon.first, end = i + ribbon.count; i < end; i++) {
        const line = lines[i];
        Physics.Fluid.Vortex.addSegmentVelocity(
          out,
          point,
          line.from,
          line.to,
          line.circulation,
          line.core,
        );
      }
    }
    return out;
  }

  /** The fastest air about any one vortex line, world units a second. */
  speed(): number {
    return this.fastest;
  }

  /**
   * World units a second the vortices' air does not exceed at `point`, or anywhere: each line
   * moves no air faster than at its core's edge, and none beyond its ribbon's box.
   */
  bound(point?: ArrayLike<number>): number {
    let most = 0;
    for (const ribbon of this.ribbons) {
      if (!point) most = Math.max(most, ribbon.bound);
      else if (within(ribbon, point)) most += ribbon.bound;
    }
    return most;
  }

  // The lines the vortices' air is worked out from, as they are now: of each its outline, the
  // trails as chords that stray from them by no more than the core
  private lay(): void {
    const { Vortex } = Physics.Fluid;
    const lines: VortexLine[] = [];
    const ribbons: VortexRibbon[] = [];
    let fastest = 0;
    for (const input of this.shed) {
      const { unit, anchor } = input;
      const vortex = sweptVortex(input);
      if (!vortex) continue;
      if (vortexEnergy(vortex, this.cell / unit, unit) < VORTEX_END) continue;
      const turning = vortexTurning(vortex, this.cell / unit);
      const placed = (nodes: number[]) => nodes.map((value, n) => value + anchor[n % 3]);
      const root = placed(input.root);
      const tip = placed(input.tip);
      const loops = input.age.length;
      const core = turning.core * unit;
      const turn = turning.circulation * unit * unit;
      const peak = Vortex.peakSpeed(turn, core);
      fastest = Math.max(fastest, peak);
      const ribbon: VortexRibbon = {
        unit,
        root,
        tip,
        first: lines.length,
        count: 0,
        low: vec3.create(),
        high: vec3.create(),
        bound: 0,
      };
      const line = (a: number[], i: number, b: number[], j: number) => {
        lines.push({
          from: Float64Array.of(a[3 * i], a[3 * i + 1], a[3 * i + 2]),
          to: Float64Array.of(b[3 * j], b[3 * j + 1], b[3 * j + 2]),
          circulation: turn,
          core,
        });
      };
      line(tip, 0, root, 0);
      chords(root, core, (i, j) => line(root, i, root, j));
      line(root, loops, tip, loops);
      chords(tip, core, (i, j) => line(tip, j, tip, i));
      ribbon.count = lines.length - ribbon.first;
      ribbon.bound = ribbon.count * peak;
      // Far from it a loop's air falls as its dipole's, Γ·A / (4π·r³), and near it as its
      // edges', Γ / (2π·d), as far as the loop is wide
      vec3.set(ribbon.low, Infinity, Infinity, Infinity);
      vec3.set(ribbon.high, -Infinity, -Infinity, -Infinity);
      for (const nodes of [root, tip]) {
        for (let n = 0; n < nodes.length; n++) {
          ribbon.low[n % 3] = Math.min(ribbon.low[n % 3], nodes[n]);
          ribbon.high[n % 3] = Math.max(ribbon.high[n % 3], nodes[n]);
        }
      }
      const faint = VORTEX_FAINT * unit;
      const size = vec3.distance(ribbon.low, ribbon.high);
      const reach =
        Math.max(
          Math.cbrt((Math.abs(turn) * vortex.area) / (4 * Math.PI * faint)),
          Math.min(Vortex.reach(turn, faint), size),
        ) + core;
      for (let k = 0; k < 3; k++) {
        ribbon.low[k] -= reach;
        ribbon.high[k] += reach;
      }
      ribbons.push(ribbon);
    }
    this.ribbons = ribbons;
    this.lines = lines;
    this.fastest = fastest;
  }
}

function within(ribbon: VortexRibbon, point: ArrayLike<number>): boolean {
  const { low, high } = ribbon;
  return (
    point[0] >= low[0] &&
    point[1] >= low[1] &&
    point[2] >= low[2] &&
    point[0] <= high[0] &&
    point[1] <= high[1] &&
    point[2] <= high[2]
  );
}

// A trail (three numbers a node) as chords from node to node, `visit(i, j)` each: as long as the
// nodes it passes over lie within `within` of it
function chords(nodes: number[], within: number, visit: (i: number, j: number) => void): void {
  const last = nodes.length / 3 - 1;
  for (let i = 0; i < last;) {
    let j = i + 1;
    while (j < last && straight(nodes, i, j + 1, within)) j++;
    visit(i, j);
    i = j;
  }
}

// Whether every node between i and j lies within `within` of the chord from i to j
function straight(nodes: number[], i: number, j: number, within: number): boolean {
  const ax = nodes[3 * i];
  const ay = nodes[3 * i + 1];
  const az = nodes[3 * i + 2];
  const dx = nodes[3 * j] - ax;
  const dy = nodes[3 * j + 1] - ay;
  const dz = nodes[3 * j + 2] - az;
  const length = dx * dx + dy * dy + dz * dz;
  for (let k = i + 1; k < j; k++) {
    const px = nodes[3 * k] - ax;
    const py = nodes[3 * k + 1] - ay;
    const pz = nodes[3 * k + 2] - az;
    const t = length > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / length)) : 0;
    if (Math.hypot(px - t * dx, py - t * dy, pz - t * dz) > within) return false;
  }
  return true;
}
