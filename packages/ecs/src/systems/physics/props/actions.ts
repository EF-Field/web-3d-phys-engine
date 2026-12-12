import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import { createNoise4D } from 'simplex-noise';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { type AirFlowSample, airFlowDensity, airFlowVelocity } from '../airFlow';
import { type AirSource, airAt, type BlastWave, flowGust, type Turbulence } from '../propAir';
import {
  flowViews,
  type HoldInput,
  type KickInput,
  type PropInput,
  type PullInput,
  type SweepInput,
} from './protocol';

// The size of the air's eddies (metres) and how fast they turn over (a second)
const EDDY_SIZE = 0.3;
const EDDY_RATE = 2;
/** How strongly a wake swirls, as a share of its speed. */
export const WAKE_TURBULENCE = 0.6;
const UP: Vec3 = [0, 1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/** A blast wave running: its air speed at the start, how fast its front runs and how far. */
export type RunningWave = BlastWave & { start: number; speed: number; reach: number };

/** A pull dealt this call: the props within `radius` of `center` are thrown toward it. */
export interface PropPull {
  center: vec3;
  radius: number;
  share: number;
  flight: number;
}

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
  inside(point: Vec3): boolean;
  /** Where along the blade `point` was met: its point there into `target`, velocity there into `velocity`. */
  bladeAt(point: vec3, target: vec3, velocity: vec3): void;
}

/**
 * What acts on the loose props in a call, for PropPiles and PropBodies: the moving air — the
 * scene's air flow, every wake point at its velocity, and the blast waves running — the pulls
 * dealt and the blades
 * sweeping. The waves run on in simulated time; what each sweep strike has hit is kept while
 * the strike goes on.
 */
export class PropActions {
  sources: AirSource[] = [];
  flow: AirFlowSample | undefined;
  // World units a second no point of the flow's grid exceeds
  flowPeak = 0;
  waves: RunningWave[] = [];
  readonly pulls: PropPull[] = [];
  // A kick and a hold act on the props themselves, simulated air or not
  kicks: KickInput[] = [];
  holds: HoldInput[] = [];
  readonly sweeps: PropSweep[] = [];
  time = 0;
  private readonly hits = new Map<number, Set<number>>();
  private readonly random = new ParticleRandom(0xa1e);
  private readonly noise = createNoise4D(() => this.random.next());
  private readonly gust = [vec3.create(), vec3.create(), vec3.create()];

  constructor(private readonly rapier: typeof RAPIER) {}

  /** Takes a call's input in: its air, new blasts, pulls and sweeps, `dt` seconds on. */
  take(input: PropInput): void {
    const dt = input.dt;
    this.time += dt;
    this.sources = input.air;
    const flow = input.flow;
    this.flow = flow && { ...flow, ...flowViews(flow.buffer, flow) };
    this.flowPeak = this.flow ? peakOf(this.flow) : 0;
    for (const wave of this.waves) {
      wave.front += wave.speed * dt;
      wave.peak = wave.start * Math.min(1, wave.width / wave.front);
    }
    this.waves = this.waves.filter((wave) => wave.front - wave.width < wave.reach);
    // A simulated air carries a blast's push itself (see air)
    for (const blast of this.flow ? [] : input.blasts) {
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
    this.pulls.length = 0;
    // A pull is a gathering of the air too: in a simulated air the force that gathers moves the
    // air, which peels and carries the props (PropPiles.stir, flyThroughAir); thrown here, they would be
    // gathered twice
    for (const pull of this.flow ? [] : input.pulls) this.pulls.push(pullOf(pull));
    const live = new Set(input.strikes);
    for (const id of this.hits.keys()) if (!live.has(id)) this.hits.delete(id);
    this.sweeps.length = 0;
    for (const sweep of input.sweeps) {
      let hits = this.hits.get(sweep.strike);
      if (!hits) this.hits.set(sweep.strike, (hits = new Set()));
      this.sweeps.push(sweptBy(this.rapier, sweep, hits));
    }
  }

  /**
   * The air's velocity at `point`. A scene whose air is simulated has it from the flow, which
   * the moves push and which resolves its own eddies down to its cells, and with `turbulence`
   * the gusts of the eddies smaller (flowGust) on the eddy field; the wakes and blast waves stand in for
   * that air only where there is none (airAt), or a move would blow the props twice. The wakes
   * still take up room (PropPiles.shove) and the blades still hit: those are contact, not air.
   */
  air(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Turbulence, swirl: vec3): vec3 {
    if (!this.flow)
      return airAt(out, point as Vec3, this.sources, this.waves, turbulence, eddies, swirl);
    airFlowVelocity(out, this.flow, point);
    if (turbulence <= 0) return out;
    // The gusts the grid does not resolve, the same eddy field the wakes swirl with
    return vec3.scaleAndAdd(out, out, eddies(swirl, point), flowGust(this.flow, point, this.gust));
  }

  /** Whether the air anywhere may move at `speed` (world units a second) or faster. */
  mayReach(speed: number): boolean {
    if (this.flow) return this.flowPeak >= speed;
    return this.waves.length > 0 || this.sources.some((s) => vec3.length(s.velocity) >= speed);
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

function pullOf(pull: PullInput): PropPull {
  return { ...pull, center: vec3.clone(pull.center) };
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
    inside: (p) =>
      shape.containsPoint({ x: at[0], y: at[1], z: at[2] }, rotation, {
        x: p[0],
        y: p[1],
        z: p[2],
      }),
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

// An interpolated velocity is no faster along an axis than that axis's fastest face, so no faster
// than those three together
function peakOf(flow: AirFlowSample): number {
  const most = (values: ArrayLike<number>) => {
    let m = Math.hypot(...flow.wind);
    for (let i = 0; i < values.length; i++) m = Math.max(m, Math.abs(values[i]));
    return m;
  };
  return Math.hypot(most(flow.u), most(flow.v), most(flow.w)) * flow.unit;
}
