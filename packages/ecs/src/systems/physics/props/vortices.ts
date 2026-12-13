import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../types/types';
import type { VortexInput } from './protocol';

// m/s: a vortex whose fastest air is slower than this has spread into the air around; and the
// air speed at which what it moves is too slow to reckon
const VORTEX_STILL = 0.5;
const VORTEX_FAINT = 0.05;
// How far apart, as a share of a world unit, two points shed as the same one may be
const SAME = 1e-6;

/**
 * The vortex of one swing of a blade: the rungs the blade lay along frame after frame, from its
 * near end (`root`) to its far end (`tip`), world units, and between each two rungs the loop shed
 * over that frame: its circulation and core as shed (SI) and its age.
 */
export interface VortexRibbon {
  unit: number;
  // Three numbers a rung
  root: number[];
  tip: number[];
  circulation: number[];
  core: number[];
  age: number[];
  // The last rung as it was shed, while the next loop may still follow it: the air carries the
  // rungs off from where the blade left them
  open: { root: Vec3; tip: Vec3 } | undefined;
  // What its air is worked out from (lines), the box beyond which it is too slow to reckon, and
  // what no air of it is faster than, world units a second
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
 * The vortices the blades have shed, spreading as they age (Physics.Fluid.Vortex) and carried
 * by the air: one a swing of a blade. A blade sheds a loop a frame about the quad it swept, and
 * each shares an edge with the one before, turning the other way about it, so what a swing's
 * loops leave between them is one loop about all it swept: the rung it started at, its two
 * trails off the blade's ends and the rung it ended at. It turns with the circulation that
 * carries the loops' impulse (ρ·Γ·A) and spreads as one line.
 *
 * Where a grid carries the air (`carried`), the vortex's impulse is the grid's from the moment it
 * is shed, and the grid's own flow turns with it at the size of its cells. What is here is the
 * part of the turning finer than a cell: of a core whose cross-section is π·a², the share of a
 * cell's face it does not fill. A core spread over a whole face is the grid's alone.
 */
export class ShedVortices {
  readonly ribbons: VortexRibbon[] = [];
  private lines: VortexLine[] = [];
  private fastest = 0;
  // World units: the cells of the grid that carries the air, none without one
  private cell = Infinity;

  /** Ages every loop by `dt` seconds, takes in those shed since and drops those gone still. */
  take(shed: readonly VortexInput[], dt: number): void {
    for (const ribbon of this.ribbons) {
      for (let i = 0; i < ribbon.age.length; i++) ribbon.age[i] += dt;
    }
    for (const input of shed) this.add(input);
    this.lay();
  }

  /** The air is carried by a grid of cells `cell` world units wide. */
  carried(cell: number): void {
    if (cell === this.cell) return;
    this.cell = cell;
    this.lay();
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

  /**
   * Carries every rung's ends over `dt` seconds at the air's velocity there, `at(out, point)`.
   * The lines follow at the next take.
   */
  drift(at: (out: vec3, point: vec3) => vec3, dt: number): void {
    const point = vec3.create();
    const flow = vec3.create();
    for (const ribbon of this.ribbons) {
      for (const nodes of [ribbon.root, ribbon.tip]) {
        for (let i = 0; i < nodes.length; i += 3) {
          at(flow, vec3.set(point, nodes[i], nodes[i + 1], nodes[i + 2]));
          for (let k = 0; k < 3; k++) nodes[i + k] += flow[k] * dt;
        }
      }
    }
  }

  // A loop shed: onto the ribbon whose last rung it starts from, or the first of a new one. Its
  // way round is the near end a frame ago, the near end now, the far end now, the far end then
  private add(input: VortexInput): void {
    const [rootBefore, rootNow, tipNow, tipBefore] = input.loop;
    const near = SAME * input.unit;
    let ribbon = this.ribbons.find(
      ({ open, unit }) =>
        open !== undefined &&
        unit === input.unit &&
        vec3.distance(open.root, rootBefore) <= near &&
        vec3.distance(open.tip, tipBefore) <= near,
    );
    if (!ribbon) {
      ribbon = {
        unit: input.unit,
        root: [...rootBefore],
        tip: [...tipBefore],
        circulation: [],
        core: [],
        age: [],
        open: undefined,
        first: 0,
        count: 0,
        low: vec3.create(),
        high: vec3.create(),
        bound: 0,
      };
      this.ribbons.push(ribbon);
    }
    ribbon.root.push(...rootNow);
    ribbon.tip.push(...tipNow);
    ribbon.circulation.push(input.circulation);
    ribbon.core.push(input.core);
    ribbon.age.push(0);
    ribbon.open = { root: [...rootNow], tip: [...tipNow] };
  }

  // The lines the ribbons' air is worked out from, as they are now: of each its outline, the
  // rung it started at, its two trails and the rung it ended at, the trails as chords that stray
  // from them by no more than the core
  private lay(): void {
    const { Vortex } = Physics.Fluid;
    const lines: VortexLine[] = [];
    let fastest = 0;
    let kept = 0;
    for (const ribbon of this.ribbons) {
      const { unit, root, tip } = ribbon;
      const loops = ribbon.age.length;
      // One vortex of the circulation that carries the loops' impulse, as old as they are
      let area = 0;
      let shed = 0;
      let thick = 0;
      let age = 0;
      for (let i = 0; i < loops; i++) {
        const a = areaOf(root, tip, i, i + 1);
        area += a;
        shed += ribbon.circulation[i] * a;
        thick += ribbon.core[i] * a;
        age += ribbon.age[i] * a;
      }
      if (!(area > 0)) continue;
      shed /= area;
      const spread = Vortex.spreadCore(thick / area, shed, Physics.const.AIR_VISCOSITY, age / area);
      const core = spread * unit;
      const fine = 1 - Math.min(1, (Math.PI * core * core) / (this.cell * this.cell));
      if (Vortex.peakSpeed(shed * fine, spread) < VORTEX_STILL) continue;
      this.ribbons[kept++] = ribbon;
      const turn = shed * fine * unit * unit;
      const peak = Vortex.peakSpeed(turn, core);
      fastest = Math.max(fastest, peak);
      ribbon.first = lines.length;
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
          Math.cbrt((Math.abs(turn) * area) / (4 * Math.PI * faint)),
          Math.min(Vortex.reach(turn, faint), size),
        ) + core;
      for (let k = 0; k < 3; k++) {
        ribbon.low[k] -= reach;
        ribbon.high[k] += reach;
      }
    }
    this.ribbons.length = kept;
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

// The area of the quad between rungs i and j: half its diagonals' cross product
function areaOf(root: number[], tip: number[], i: number, j: number): number {
  const d1 = [0, 1, 2].map((k) => tip[3 * j + k] - root[3 * i + k]);
  const d2 = [0, 1, 2].map((k) => tip[3 * i + k] - root[3 * j + k]);
  return (
    0.5 *
    Math.hypot(
      d1[1] * d2[2] - d1[2] * d2[1],
      d1[2] * d2[0] - d1[0] * d2[2],
      d1[0] * d2[1] - d1[1] * d2[0],
    )
  );
}
