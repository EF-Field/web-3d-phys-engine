import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import { createNoise4D } from 'simplex-noise';
import type { MoveTier } from '../../../components/combat/CastEffectsComponent';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { airWaveAt } from '../airWave';
import type { AirSource, BlastWave, Turbulence } from '../propAir';
import type { AirWaveInput, KickInput, PropInput, SweepInput, VortexInput } from './protocol';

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

// m/s: a vortex whose fastest air is slower than this has spread into the air around; and the
// air speed at which what it moves is too slow to reckon
const VORTEX_STILL = 0.5;
const VORTEX_FAINT = 0.05;

/**
 * A vortex loop a blade shed, spreading as it ages (Physics.Fluid.Vortex): its corners (world
 * units), its circulation (world units² a second) and core now (world units), and the box about
 * it beyond which its air is too slow to reckon.
 */
export interface RunningVortex {
  loop: Float64Array;
  circulation: number;
  core: number;
  // As shed, SI
  shed: VortexInput;
  age: number;
  low: vec3;
  high: vec3;
}

/**
 * A blade's sweep under one of its wielder's sweep strikes: the shape it swept between its ends
 * a frame ago and now, placed at `at` / `rotation`.
 */
export interface PropSweep {
  // The strike's id, and the prop bodies it has hit
  strike: number;
  hits: Set<number>;
  // kg the blade strikes with
  mass: number;
  tier: MoveTier;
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
  /**
   * Where along the blade `point` was met: its point there into `target`, velocity there into
   * `velocity`, and the blade's direction there (unit, from its near end to its far end) into
   * `along` when given.
   */
  bladeAt(point: vec3, target: vec3, velocity: vec3, along?: vec3): void;
}

/**
 * What happens to the loose props in a call, whatever level of physics works it out (PropModels):
 * the bodies moving through them — every wake point at its velocity — the blast waves running
 * and the air waves flying, the kicks dealt, the force fields holding and the blades sweeping.
 * The waves run on in simulated time; what each sweep strike has hit is kept while the strike
 * goes on.
 */
export class PropFacts {
  wakes: AirSource[] = [];
  waves: RunningWave[] = [];
  kicks: KickInput[] = [];
  // The force fields holding, as the one field the props lie in
  field: Physics.Field.Sum = Physics.Field.sum([]);
  // Air waves are air of their own: within one, its air is all there is, whatever air lies about
  airWaves: AirWaveInput[] = [];
  vortices: RunningVortex[] = [];
  readonly sweeps: PropSweep[] = [];
  time = 0;
  // Seconds the last call took the world on
  dt = 0;
  private readonly hits = new Map<number, Set<number>>();
  private readonly random = new ParticleRandom(0xa1e);
  private readonly noise = createNoise4D(() => this.random.next());

  constructor(private readonly rapier: typeof RAPIER) {}

  /** Takes a call's input in: its wakes, new blasts, kicks, holds and sweeps, `dt` seconds on. */
  take(input: PropInput): void {
    const dt = input.dt;
    this.time += dt;
    this.dt = dt;
    this.wakes = input.wakes;
    this.spreadVortices(input.vortices, dt);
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
    this.field = Physics.Field.sum(input.holds);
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

  /** The air of the air wave `point` lies in, into `out`: whether it lies in one. */
  airWaveAt(out: vec3, point: Vec3 | vec3): boolean {
    for (const wave of this.airWaves) {
      const velocity = airWaveAt(wave, wave.anchor, point);
      if (velocity) {
        vec3.set(out, velocity[0], velocity[1], velocity[2]);
        return true;
      }
    }
    return false;
  }

  /** Adds to `out` the air velocity (world units a second) of the vortices at `point`. */
  addVortexVelocity(out: vec3, point: Vec3 | vec3): vec3 {
    for (const vortex of this.vortices) {
      const { low, high, loop, circulation, core } = vortex;
      if (
        point[0] < low[0] ||
        point[1] < low[1] ||
        point[2] < low[2] ||
        point[0] > high[0] ||
        point[1] > high[1] ||
        point[2] > high[2]
      ) {
        continue;
      }
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        Physics.Fluid.Vortex.addSegmentVelocity(
          out,
          point,
          loop.subarray(3 * i, 3 * i + 3),
          loop.subarray(3 * j, 3 * j + 3),
          circulation,
          core,
        );
      }
    }
    return out;
  }

  /** The fastest air of the vortices, world units a second. */
  vortexSpeed(): number {
    let fastest = 0;
    for (const { circulation, core } of this.vortices) {
      fastest = Math.max(fastest, Physics.Fluid.Vortex.peakSpeed(circulation, core));
    }
    return fastest;
  }

  /** Carries every vortex over the last call at the air's velocity at its middle, `at(out, p)`. */
  driftVortices(at: (out: vec3, point: vec3) => vec3): void {
    const middle = vec3.create();
    const flow = vec3.create();
    for (const vortex of this.vortices) {
      const { loop } = vortex;
      vec3.set(
        middle,
        (loop[0] + loop[3] + loop[6] + loop[9]) / 4,
        (loop[1] + loop[4] + loop[7] + loop[10]) / 4,
        (loop[2] + loop[5] + loop[8] + loop[11]) / 4,
      );
      at(flow, middle);
      for (let i = 0; i < 12; i++) loop[i] += flow[i % 3] * this.dt;
      for (let k = 0; k < 3; k++) {
        vortex.low[k] += flow[k] * this.dt;
        vortex.high[k] += flow[k] * this.dt;
      }
    }
  }

  // The vortices spread `dt` on, those gone still dropped, those shed since added
  private spreadVortices(shed: VortexInput[], dt: number): void {
    const { Vortex } = Physics.Fluid;
    for (const vortex of this.vortices) vortex.age += dt;
    for (const input of shed) {
      this.vortices.push({
        loop: Float64Array.from(input.loop.flat()),
        circulation: 0,
        core: 0,
        shed: input,
        age: 0,
        low: vec3.create(),
        high: vec3.create(),
      });
    }
    this.vortices = this.vortices.filter((vortex) => {
      const { shed: input, loop } = vortex;
      const core = Vortex.spreadCore(
        input.core,
        input.circulation,
        Physics.const.AIR_VISCOSITY,
        vortex.age,
      );
      if (Vortex.peakSpeed(input.circulation, core) < VORTEX_STILL) return false;
      const { unit } = input;
      vortex.circulation = input.circulation * unit * unit;
      vortex.core = core * unit;
      // Far from it a loop's air falls as its dipole's, Γ·A / (4π·r³)
      const d1 = [0, 1, 2].map((k) => loop[6 + k] - loop[k]);
      const d2 = [0, 1, 2].map((k) => loop[9 + k] - loop[3 + k]);
      const area =
        0.5 *
        Math.hypot(
          d1[1] * d2[2] - d1[2] * d2[1],
          d1[2] * d2[0] - d1[0] * d2[2],
          d1[0] * d2[1] - d1[1] * d2[0],
        );
      // and near it as its edges', Γ / (2π·d), as far as the loop is wide
      const size = Math.max(Math.hypot(d1[0], d1[1], d1[2]), Math.hypot(d2[0], d2[1], d2[2]));
      const faint = VORTEX_FAINT * unit;
      const reach =
        Math.max(
          Math.cbrt((Math.abs(vortex.circulation) * area) / (4 * Math.PI * faint)),
          Math.min(Vortex.reach(vortex.circulation, faint), size),
        ) + vortex.core;
      for (let k = 0; k < 3; k++) {
        const a = Math.min(loop[k], loop[3 + k], loop[6 + k], loop[9 + k]);
        const b = Math.max(loop[k], loop[3 + k], loop[6 + k], loop[9 + k]);
        vortex.low[k] = a - reach;
        vortex.high[k] = b + reach;
      }
      return true;
    });
  }

  /** The fastest air of the air waves, world units a second. */
  airWaveSpeed(): number {
    let fastest = 0;
    for (const wave of this.airWaves) fastest = Math.max(fastest, Math.hypot(...wave.velocity));
    return fastest;
  }

  /** Where what the force fields reach comes to rest, under a gravity of `gravity` world units a second². */
  wells(gravity: number): Physics.Field.Well[] {
    return Physics.Field.wells(this.field, gravity);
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
  // The swept quad lies in a slab: about its plane, as thick as its corners stand off it. What
  // lies outside the slab or the sphere about the corners the volume cannot meet, which tells
  // most points apart without asking the shape
  const normal = vec3.cross(
    vec3.create(),
    axis,
    vec3.subtract(vec3.create(), before.slice(0, 3) as vec3, from),
  );
  const flat = vec3.length(normal) > 1e-9;
  let off = 0;
  if (flat) {
    vec3.normalize(normal, normal);
    for (const corner of corners) {
      off = Math.max(off, Math.abs(vec3.dot(vec3.subtract(offset, corner as vec3, from), normal)));
    }
  }
  return {
    strike: sweep.strike,
    hits,
    mass: sweep.mass,
    tier: sweep.tier,
    shape,
    at,
    rotation,
    radius,
    center: [middle[0], middle[1], middle[2]],
    bound,
    meets: (p, reach) => {
      const within = radius + reach;
      if (Math.hypot(p[0] - middle[0], p[1] - middle[1], p[2] - middle[2]) > bound + within) {
        return false;
      }
      if (flat) {
        const out =
          (p[0] - from[0]) * normal[0] +
          (p[1] - from[1]) * normal[1] +
          (p[2] - from[2]) * normal[2];
        if (Math.abs(out) > off + within) return false;
      }
      const point = { x: p[0], y: p[1], z: p[2] };
      const place = { x: at[0], y: at[1], z: at[2] };
      if (reach <= 0) return shape.containsPoint(place, rotation, point);
      const projection = shape.projectPoint(place, rotation, point, true);
      if (projection.isInside) return true;
      const q = projection.point;
      return Math.hypot(q.x - p[0], q.y - p[1], q.z - p[2]) <= reach;
    },
    bladeAt: (point, target, velocity, along) => {
      vec3.subtract(offset, point, from);
      const s =
        length > 0 ? Math.min(1, Math.max(0, vec3.dot(offset, axis) / (length * length))) : 0;
      for (let k = 0; k < 3; k++) {
        const end = before[k] + (before[k + 3] - before[k]) * s;
        const now = from[k] + (to[k] - from[k]) * s;
        velocity[k] = (now - end) / dt;
        target[k] = now;
      }
      if (along) vec3.normalize(along, axis);
    },
  };
}
