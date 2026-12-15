import type { KernelModule } from '@kernels/module';
import { type SimplexTables, simplexTables } from '@kernels/noise';
import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import { createNoise4D } from 'simplex-noise';
import type { MoveTier } from '../../../components/combat/CastEffectsComponent';
import { Scope } from '../../../core/spatial/Scope';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { inAirWave } from '../airWave';
import type { AirSource, BlastWave, Eddies } from '../propAir';
import type { AirWaveInput, KickInput, PropInput, SweepInput } from './protocol';
import { inView } from './view';
import { ShedVortices } from './vortices';

// The size of the air's eddies (metres) and how fast they turn over (a second)
const EDDY_SIZE = 0.3;
const EDDY_RATE = 2;
// The one noise the eddies are made of, and where in it each component of their velocity is read
const EDDY_SEED = 0xa1e;
const EDDY_OFFSETS = [
  [0, 0, 0],
  [31.4, 0, 0],
  [0, 47.2, 0],
] as const;
/** How strongly a wake swirls, as a share of its speed. */
export const WAKE_TURBULENCE = 0.6;
const UP: Vec3 = [0, 1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const IDENTITY_QUAT = quat.create();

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

// Metres: how far out of view a prop may come into it within a call's time
const VIEW_BESIDE = 1;

/**
 * What happens to the loose props in a call, whatever level of physics works it out (PropModels):
 * the bodies moving through them — every wake point at its velocity — the blast waves running
 * and the air waves flying, the kicks dealt, the force fields holding and the blades sweeping.
 * The waves run on in simulated time; what each sweep strike has hit is kept while the strike
 * goes on.
 */
export class PropFacts {
  wakes: AirSource[] = [];
  waves: BlastWave[] = [];
  kicks: KickInput[] = [];
  // The force fields holding, as the one field the props lie in
  field: Physics.Field.Sum = Physics.Field.sum([]);
  // Where that field reaches
  readonly held = new Scope();
  // Air waves are air of their own: within one, its air is all there is, whatever air lies about
  airWaves: AirWaveInput[] = [];
  // The planes about what the camera sees, none when everything counts as seen
  view: Float32Array | undefined;
  readonly vortices = new ShedVortices();
  readonly sweeps: PropSweep[] = [];
  time = 0;
  // Seconds the last call took the world on
  dt = 0;
  private readonly hits = new Map<number, Set<number>>();
  private readonly noise = createNoise4D(eddyRandom());

  constructor(private readonly rapier: typeof RAPIER) {}

  /** Takes a call's input in: its wakes, new blasts, kicks, holds and sweeps, `dt` seconds on. */
  take(input: PropInput): void {
    const dt = input.dt;
    this.time += dt;
    this.dt = dt;
    this.wakes = input.wakes;
    this.vortices.take(input.vortices);
    this.waves = input.blasts.map((blast) => ({
      center: vec3.clone(blast.center),
      front: blast.front,
      width: blast.width,
      peak: blast.peak,
      depth: blast.depth,
    }));
    this.kicks = input.kicks;
    this.field = Physics.Field.sum(input.holds);
    this.held.clear();
    for (const [low, high] of this.field.bounds) {
      this.held.box(low[0], low[1], low[2], high[0], high[1], high[2]);
    }
    this.airWaves = input.airWaves;
    this.view = input.view;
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
   * Whether a prop at (x, y, z), in a world of `unit` units a metre, may be seen before the next
   * call has worked it out: in view, or near enough to come into it.
   */
  sees(x: number, y: number, z: number, unit: number): boolean {
    return !this.view || inView(this.view, x, y, z, VIEW_BESIDE * unit);
  }

  /** The air of the air blade `point` lies in, into `out`: whether it lies in one. */
  airWaveAt(out: vec3, point: Vec3 | vec3): boolean {
    for (const wave of this.airWaves) {
      if (inAirWave(wave, wave.anchor, point)) {
        const { velocity } = wave;
        vec3.set(out, velocity[0], velocity[1], velocity[2]);
        return true;
      }
    }
    return false;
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
  eddies(unit: number): Eddies {
    const size = EDDY_SIZE * unit;
    const s = this.time * EDDY_RATE;
    const noise = this.noise;
    return {
      at: (out, p) =>
        vec3.set(
          out,
          noise(p[0] / size, p[1] / size, p[2] / size, s),
          noise(p[0] / size + 31.4, p[1] / size, p[2] / size, s),
          noise(p[0] / size, p[1] / size + 47.2, p[2] / size, s),
        ),
      frequency: 1 / size,
      phase: s,
      offsets: EDDY_OFFSETS,
    };
  }

  /** The tables of the eddies' noise in `kernels`' memory, for its noise kernels. */
  eddyTables(kernels: KernelModule): SimplexTables {
    return simplexTables(kernels, eddyRandom());
  }
}

// Of a blade's length, how far a part of its sweep may cut short of the arc it swept
const CHORD = 0.02;

/**
 * A frame's sweep as the blade went: turning as it moved, its far end ran on an arc, which the
 * quad between its ends then and now cuts across as a chord. The blade turned from its direction
 * then to its direction now, about the shortest axis, as its near end went straight: the sweep is
 * cut into steps over which the chord strays from the arc by no more than the blade's thickness
 * or CHORD of its length, the larger.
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
  // A chord over the angle φ strays from its arc by length·(1 − cos(φ/2)), within the plane it
  // sweeps: short of the arc's far edge, not across the blade, so it may stray by CHORD of the
  // blade's length however thin the blade is
  const most = 2 * Math.acos(1 - Math.max(radius / length, CHORD));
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

// The eddies' noise is one function wherever it is worked out: the same numbers seed its tables
function eddyRandom(): () => number {
  const random = new ParticleRandom(EDDY_SEED);
  return () => random.next();
}
