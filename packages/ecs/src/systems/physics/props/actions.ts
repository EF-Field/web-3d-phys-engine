import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import { createNoise4D } from 'simplex-noise';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { type AirFlowSample, airFlowDensity, airFlowVelocity, FlowPeaks } from '../airFlow';
import { airWaveAt } from '../airWave';
import { type AirSource, airAt, type BlastWave, FlowGusts, type Turbulence } from '../propAir';
import {
  type AirWaveInput,
  flowViews,
  type HoldInput,
  type KickInput,
  type PropInput,
  type SweepInput,
} from './protocol';

// The size of the air's eddies (metres) and how fast they turn over (a second)
const EDDY_SIZE = 0.3;
const EDDY_RATE = 2;
/** How strongly a wake swirls, as a share of its speed. */
export const WAKE_TURBULENCE = 0.6;
const UP: Vec3 = [0, 1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const IDENTITY_QUAT = quat.create();

/** A blast wave running: its air speed at the start, how fast its front runs and how far. */
export type RunningWave = BlastWave & { start: number; speed: number; reach: number };

/**
 * A blade's sweep under one of its wielder's sweep strikes: the shape it swept between its ends
 * a frame ago and now, placed at `at` / `rotation`.
 */
export interface PropSweep {
  // The strike's id, and the prop bodies it has hit
  strike: number;
  hits: Set<number>;
  transfer: number;
  lift: number;
  shape: RAPIER.Shape;
  at: Vec3;
  rotation: { x: number; y: number; z: number; w: number };
  // The blade's thickness, world units
  radius: number;
  // A sphere about the swept quad's corners (the blade's thickness not in it)
  center: Vec3;
  bound: number;
  /** Whether something about `point` reaching `reach` from it meets the swept volume. */
  meets(point: Vec3, reach: number): boolean;
  /** Where along the blade `point` was met: its point there into `target`, velocity there into `velocity`. */
  bladeAt(point: vec3, target: vec3, velocity: vec3): void;
}

/**
 * What acts on the loose props in a call, for PropPiles and PropBodies: the moving air — the
 * scene's air flow, every wake point at its velocity, and the blast waves running — the kicks
 * dealt, the force fields holding and the blades
 * sweeping. The waves run on in simulated time; what each sweep strike has hit is kept while
 * the strike goes on.
 */
export class PropActions {
  sources: AirSource[] = [];
  // The wakes as the props feel them over a simulated air: each the part of its air the grid
  // does not hold (subgridOf)
  private subgrid: AirSource[] = [];
  flow: AirFlowSample | undefined;
  private readonly peaks = new FlowPeaks();
  waves: RunningWave[] = [];
  // A kick and a hold are body forces: they act on the props themselves, simulated air
  // or not, wherever its grid lies
  kicks: KickInput[] = [];
  holds: HoldInput[] = [];
  // Air waves are air of their own: within one, its air is all there is, whatever air lies about
  airWaves: AirWaveInput[] = [];
  readonly sweeps: PropSweep[] = [];
  time = 0;
  private readonly hits = new Map<number, Set<number>>();
  private readonly random = new ParticleRandom(0xa1e);
  private readonly noise = createNoise4D(() => this.random.next());
  private readonly gusts = new FlowGusts();
  private readonly local = vec3.create();

  constructor(private readonly rapier: typeof RAPIER) {}

  /** Takes a call's input in: its air, new blasts, kicks, holds and sweeps, `dt` seconds on. */
  take(input: PropInput): void {
    const dt = input.dt;
    this.time += dt;
    this.sources = input.air;
    const flow = input.flow;
    this.flow = flow && { ...flow, ...flowViews(flow.buffer, flow) };
    if (this.flow) {
      this.peaks.renew(this.flow);
      this.gusts.renew(this.flow);
    }
    const cell = this.flow && (this.flow.cellSize * this.flow.unit) ** 3;
    this.subgrid = cell ? this.sources.map((source) => subgridOf(source, cell)) : this.sources;
    for (const wave of this.waves) {
      wave.front += wave.speed * dt;
      wave.peak = wave.start * Math.min(1, wave.width / wave.front);
    }
    this.waves = this.waves.filter((wave) => wave.front - wave.width < wave.reach);
    for (const blast of input.blasts) {
      this.waves.push({
        center: vec3.clone(blast.center),
        front: 0,
        width: blast.width,
        peak: blast.peak,
        start: blast.peak,
        speed: blast.speed,
        reach: blast.reach,
      });
    }
    this.kicks = input.kicks;
    this.holds = input.holds;
    this.airWaves = input.airWaves;
    const live = new Set(input.strikes);
    for (const id of this.hits.keys()) if (!live.has(id)) this.hits.delete(id);
    this.sweeps.length = 0;
    for (const sweep of input.sweeps) {
      let hits = this.hits.get(sweep.strike);
      if (!hits) this.hits.set(sweep.strike, (hits = new Set()));
      for (const part of arcOf(sweep)) this.sweeps.push(sweptBy(this.rapier, part, hits));
    }
  }

  /**
   * The air's velocity at `point`. Without a simulated air it is the wakes' and the blast waves'
   * (airAt). A scene whose air is simulated has it from the flow, which the moves push and which
   * resolves its own eddies down to its cells, and with `turbulence` the gusts of the eddies
   * smaller (flowGust) on the eddy field; on top of it what the grid cannot hold: the blast
   * waves, whose outward rush is the air compressed, which the grid's projection takes out
   * whole, and of each wake the part finer than its cells (subgridOf). The wakes still take up
   * room (PropPiles.shove) and the blades still hit: those are contact, not air.
   */
  air(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Turbulence, swirl: vec3): vec3 {
    if (inAirWave(out, this.airWaves, point)) return out;
    if (!this.flow)
      return airAt(out, point as Vec3, this.sources, this.waves, turbulence, eddies, swirl);
    const local = airAt(
      this.local,
      point as Vec3,
      this.subgrid,
      this.waves,
      turbulence,
      eddies,
      swirl,
    );
    airFlowVelocity(out, this.flow, point);
    const gust = turbulence > 0 ? this.gusts.at(point, out) : 0;
    vec3.add(out, out, local);
    if (turbulence <= 0) return out;
    // The gusts the grid does not resolve, the same eddy field the wakes swirl with
    return vec3.scaleAndAdd(out, out, eddies(swirl, point), gust);
  }

  /**
   * Whether the air may move at `speed` (world units a second) or faster anywhere, or about
   * `point`: there the flow's only in the cell the point lies in (FlowPeaks), the wakes' and the
   * waves' wherever they are.
   */
  mayReach(speed: number, point?: Vec3 | vec3): boolean {
    if (this.airWaves.some((wave) => Math.hypot(...wave.velocity) >= speed)) return true;
    if (this.waves.length > 0) return true;
    let local = 0;
    for (const source of this.subgrid) local = Math.max(local, vec3.length(source.velocity));
    if (!this.flow) return local >= speed;
    return !point || this.peaks.at(point) + local >= speed;
  }

  /** kg/m³ of the air at `point`. */
  density(point: Vec3 | vec3): number {
    return this.flow ? airFlowDensity(this.flow, point) : Physics.const.AIR_DENSITY;
  }

  /** The turbulent field of eddies EDDY_SIZE metres across, turning over at EDDY_RATE. */
  eddies(unit: number): Turbulence {
    const size = EDDY_SIZE * unit;
    const s = this.time * EDDY_RATE;
    const noise = this.noise;
    return (out, p) =>
      vec3.set(
        out,
        noise(p[0] / size, p[1] / size, p[2] / size, s),
        noise(p[0] / size + 31.4, p[1] / size, p[2] / size, s),
        noise(p[0] / size, p[1] / size + 47.2, p[2] / size, s),
      );
  }
}

// A wake as the props feel it over a grid of cells `cell` world units³: the grid takes the wake's
// momentum into the cells it lies in, so of its velocity the grid shows it a cell's worth
// diluted by the cell's volume over the wake's own; the rest is too fine for the grid
function subgridOf(source: AirSource, cell: number): AirSource {
  const held = Math.min(1, ((4 / 3) * Math.PI * source.radius ** 3) / cell);
  return { ...source, velocity: vec3.scale(vec3.create(), source.velocity, 1 - held) };
}

// The air of the air wave `point` lies in, into `out`: whether it lies in one
function inAirWave(out: vec3, waves: AirWaveInput[], point: Vec3 | vec3): boolean {
  for (const wave of waves) {
    const velocity = airWaveAt(wave, wave.anchor, point);
    if (velocity) {
      vec3.set(out, velocity[0], velocity[1], velocity[2]);
      return true;
    }
  }
  return false;
}

/**
 * A frame's sweep as the blade went: turning as it moved, its far end ran on an arc, which the
 * quad between its ends then and now cuts across as a chord. The blade turned from its direction
 * then to its direction now, about the shortest axis, as its near end went straight: the sweep is
 * cut into steps over which the chord strays from the arc by no more than the blade's thickness.
 */
export function arcOf(sweep: SweepInput): SweepInput[] {
  const { before, from, to, radius } = sweep;
  const near0 = vec3.fromValues(before[0], before[1], before[2]);
  const along0 = vec3.fromValues(
    before[3] - before[0],
    before[4] - before[1],
    before[5] - before[2],
  );
  const along1 = vec3.fromValues(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
  const length0 = vec3.length(along0);
  const length1 = vec3.length(along1);
  const length = Math.max(length0, length1);
  if (length0 === 0 || length1 === 0 || length <= radius) return [sweep];
  vec3.scale(along0, along0, 1 / length0);
  vec3.scale(along1, along1, 1 / length1);
  const turned = vec3.angle(along0, along1);
  // A chord over the angle φ strays from its arc by length·(1 − cos(φ/2))
  const most = 2 * Math.acos(1 - radius / length);
  const steps = Math.ceil(turned / most);
  if (steps <= 1) return [sweep];
  const turn = quat.rotationTo(quat.create(), along0, along1);
  const part = quat.create();
  const ends = (s: number): [number, number, number, number, number, number] => {
    quat.slerp(part, IDENTITY_QUAT, turn, s);
    const direction = vec3.transformQuat(vec3.create(), along0, part);
    const near = vec3.lerp(vec3.create(), near0, from as vec3, s);
    const far = vec3.scaleAndAdd(vec3.create(), near, direction, length0 + (length1 - length0) * s);
    return [near[0], near[1], near[2], far[0], far[1], far[2]];
  };
  const parts: SweepInput[] = [];
  let then = ends(0);
  for (let k = 1; k <= steps; k++) {
    const now = k === steps ? [...from, ...to] : ends(k / steps);
    parts.push({
      ...sweep,
      before: then,
      from: [now[0], now[1], now[2]],
      to: [now[3], now[4], now[5]],
      dt: sweep.dt / steps,
    });
    then = [now[0], now[1], now[2], now[3], now[4], now[5]];
  }
  return parts;
}

// The shape a blade swept from its ends a frame ago to now: the quad between them rounded by the
// blade's thickness, or a capsule along the blade when the quad has no hull — the blade stood
// still, moved along itself, or shrank to a point (a weapon scaled away; then a ball of its
// thickness). Whether the corners have a hull is rapier's to say: its hull fails on slivers far
// wider than any tolerance worth predicting here, and a shape without a hull fails every query.
function sweptBy(rapier: typeof RAPIER, sweep: SweepInput, hits: Set<number>): PropSweep {
  const { before, radius, dt } = sweep;
  const from = vec3.clone(sweep.from);
  const to = vec3.clone(sweep.to);
  const length = vec3.distance(from, to);
  const hull = new Float32Array(12);
  hull.set(before);
  hull.set(from, 6);
  hull.set(to, 9);
  let shape: RAPIER.Shape = new rapier.RoundConvexPolyhedron(hull, null, radius);
  let at: Vec3 = [0, 0, 0];
  let rotation = IDENTITY;
  const built = shape.intoRaw();
  if (built) built.free();
  else {
    const middle = vec3.lerp(vec3.create(), from, to, 0.5);
    at = [middle[0], middle[1], middle[2]];
    const along = vec3.normalize(vec3.create(), vec3.subtract(vec3.create(), to, from));
    const [x, y, z, w] = quat.rotationTo(quat.create(), UP, along);
    rotation = { x, y, z, w };
    shape = new rapier.Capsule(length / 2, radius);
  }
  const middle = vec3.create();
  const corners = [before.slice(0, 3), before.slice(3, 6), from, to];
  for (const corner of corners) vec3.scaleAndAdd(middle, middle, corner as vec3, 0.25);
  let bound = 0;
  for (const corner of corners) bound = Math.max(bound, vec3.distance(middle, corner as vec3));
  const axis = vec3.subtract(vec3.create(), to, from);
  const offset = vec3.create();
  return {
    strike: sweep.strike,
    hits,
    transfer: sweep.transfer,
    lift: sweep.lift,
    shape,
    at,
    rotation,
    radius,
    center: [middle[0], middle[1], middle[2]],
    bound,
    meets: (p, reach) => {
      const point = { x: p[0], y: p[1], z: p[2] };
      const place = { x: at[0], y: at[1], z: at[2] };
      if (reach <= 0) return shape.containsPoint(place, rotation, point);
      const projection = shape.projectPoint(place, rotation, point, true);
      if (projection.isInside) return true;
      const q = projection.point;
      return Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]) <= reach;
    },
    bladeAt: (point, target, velocity) => {
      vec3.subtract(offset, point, from);
      const along =
        length > 0 ? Math.min(1, Math.max(0, vec3.dot(offset, axis) / (length * length))) : 0;
      for (let k = 0; k < 3; k++) {
        const end = before[k] + (before[k + 3] - before[k]) * along;
        const now = from[k] + (to[k] - from[k]) * along;
        velocity[k] = (now - end) / dt;
        target[k] = now;
      }
    },
  };
}
