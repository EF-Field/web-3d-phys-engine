import { Physics } from '@physics';
import type { VfxParticleSystem, VfxTrails } from '@renderer/assets/vfx/types';
import { PARTICLE_INSTANCE, PARTICLE_INSTANCE_FLOATS } from '@renderer/frame/types';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { evalCurve, evalCurve3, evalGradient, evalKeyedCurve, isZeroCurve } from './curves';
import type { EmissionKeys } from './effectPose';
import { fractalNoise } from './noise';
import { PARTICLE_RANDOMS, ParticleRandom, Salt } from './random';
import type { ParticleShapeMesh } from '@renderer/assets/vfx/resources';
import { resolveShape, sampleShape, type ResolvedShape } from './shape';
import { type TrailPath, TrailPaths, TrailWriter } from './trails';

const INITIAL_CAPACITY = 64;

/** What the effect hands a system for one fixed step. */
export interface ParticleStepInput {
  // The system's world matrix at the start and the end of the step
  previous: mat4;
  current: mat4;
  // Emission is on (the effect has not been told to stop emitting)
  emitting: boolean;
}

/**
 * An emitter's running emission state: the fractional particles owed by rate over time and
 * over distance. A system has its own; every particle a birth sub-emitter rides has one.
 */
export interface EmitterState {
  rate: number;
  distance: number;
}

/** What a system needs to write this frame's instances. */
export interface ParticleWriteInput {
  // The system's world matrix now
  matrix: mat4;
  // Simulated time not yet covered by a whole step, in effect seconds (positions and ages are
  // extrapolated by it, so a frame between two steps does not show the older one)
  remainder: number;
  camera: vec3 | undefined;
  // World units per unit of the frame the effect is authored in (its host's scale): the one
  // scale above the system that 'local' and 'shape' scaling still size particles by, being no
  // transform of the effect's own
  unit: number;
}

// Scratch, shared by every system: the simulation is single-threaded and never re-entrant
const shapeOut = new Float32Array(6);
const birthMatrix = mat4.create();
const rotationCurrent = quat.create();
const rotationInverse = quat.create();
const gravitySim = vec3.create();
const tmp = vec3.create();
const tmp2 = vec3.create();
const color = new Float32Array(4);
const emitterVelocity = vec3.create();
const subInput: ParticleStepInput = {
  previous: mat4.create(),
  current: mat4.create(),
  emitting: true,
};
const inverseCurrent = mat4.create();

/**
 * A parent particle as a birth sub-emitter's children inherit it (SubModule's inherit flags,
 * VfxParticleSystem.subEmitters[].inherit): Unity adds the parent's rotation to the child's
 * start rotation, multiplies the child's start size and start color by the parent's current
 * ones, and shortens its lifetime by the share of the parent's life that is left.
 */
export interface ParentParticle {
  readonly rotation: Float32Array; // 3
  readonly size: Float32Array; // 3, start size × size over lifetime
  readonly color: Float32Array; // 4, start color × color over lifetime
  remaining: number; // 1 − age / lifetime
}

export interface SubEmitterInherit {
  rotation: boolean;
  size: boolean;
  color: boolean;
  lifetime: boolean;
}

export function createParentParticle(): ParentParticle {
  return {
    rotation: new Float32Array(3),
    size: new Float32Array(3),
    color: new Float32Array(4),
    remaining: 1,
  };
}

// The parent the sub-emission in progress inherits from, if its link inherits anything
let subParent: { particle: ParentParticle; inherit: SubEmitterInherit } | null = null;

const tmp3 = vec3.create();
const boundsMin = vec3.create();
const boundsMax = vec3.create();
const linear = mat3.create();

/** Elementwise blend of two matrices: the emitter pose partway through a step. */
export function lerpMatrix(out: mat4, a: mat4, b: mat4, t: number): mat4 {
  mat4.subtract(out, b, a);
  return mat4.multiplyScalarAndAdd(out, a, out, t);
}

function axisScale(m: mat4): number {
  mat4.getScaling(tmp3, m);
  return (tmp3[0] + tmp3[1] + tmp3[2]) / 3;
}

/**
 * One Shuriken particle system, simulated on the CPU in fixed steps. Particles are stored as
 * structure-of-arrays sized lazily up to maxParticles, kept in birth order (removal compacts
 * stably), in the system's simulation space: system space for a local system (transformed on
 * write), world space for a world system (left behind when the emitter moves).
 *
 * Per particle the state keeps only what integrates over time (position, base velocity,
 * rotation, age) and what is drawn once at birth (lifetime, start size / color / rotation, a
 * seed); every curve over the lifetime is evaluated from the age when it is needed.
 */
export class ParticleSystemSimulation {
  readonly def: VfxParticleSystem;
  readonly local: boolean;
  private readonly baseSeed: number;
  private readonly random = new ParticleRandom();
  private readonly shape: ResolvedShape | undefined;
  private readonly sizeScaleLocal: number;

  // Emitter
  private time = 0; // system seconds since the effect started (simulationSpeed applied)
  private delay = 0;
  // The shape's arc / radius passes at emitter time `shapePhaseAt` (loop and ping-pong modes)
  private arcPhase = 0;
  private radiusPhase = 0;
  private shapePhaseAt = 0;
  private readonly own: EmitterState = { rate: 0, distance: 0 };
  // The emission rate scalars an animation clip keys now (EffectPose.emissionAt), written by
  // the effect before each step; NaN keeps the authored curve's
  readonly emissionKeys: EmissionKeys = {
    rateOverTime: Number.NaN,
    rateOverTimeMin: Number.NaN,
    rateOverDistance: Number.NaN,
    rateOverDistanceMin: Number.NaN,
  };
  private prewarmPending = false;
  private stepDt = 0; // system seconds of the step being simulated
  // The emitter's world origin at the end of the step (the world-space orbit / radial center)
  private readonly origin = vec3.create();
  // The system's world matrix at the end of the last step
  private readonly current = mat4.create();

  // Sub-emitters: a system another one emits from (SubModule) does not emit on its own; a
  // system with death sub-emitters records where its particles die, in world space, each step
  subEmitter = false;
  recordDeaths = false;
  readonly deaths: number[] = [];
  private nextId = 0;

  // Particles
  count = 0;
  private capacity = 0;
  private position = new Float32Array(0); // 3
  private velocity = new Float32Array(0); // 3, base velocity (gravity, forces, drag)
  private motion = new Float32Array(0); // 3, total velocity of the last step
  private rotation = new Float32Array(0); // 3
  private noise = new Float32Array(0); // 3, last raw noise sample
  private startSize = new Float32Array(0); // 3
  private startColor = new Float32Array(0); // 4
  private age = new Float32Array(0);
  private ids = new Uint32Array(0); // birth serial, identifies a particle across compaction
  private lifetime = new Float32Array(0);
  private flip = new Float32Array(0); // ±1, randomizeRotationDirection
  private randoms = new Float32Array(0); // PARTICLE_RANDOMS, drawn at birth

  // Output
  private instances = new Float32Array(0);
  private instanceView = new Float32Array(0);
  private worldPosition = new Float32Array(0); // 3, scratch for sorting and bounds
  private order = new Uint32Array(0);
  private sortKey = new Float32Array(0);
  private readonly byDistance = (a: number, b: number) => this.sortKey[b] - this.sortKey[a];
  readonly center: [number, number, number] = [0, 0, 0];

  // Trails (VfxParticleSystem.trails): the paths particles laid (mode 'particles'), and the
  // segments the last write drew
  private readonly trailPaths: TrailPaths | undefined;
  private readonly trailWriter: TrailWriter | undefined;
  private steps = 0;
  private instanceOf = new Int32Array(0); // particle index → its instance in the last write
  private ribbonSource = new Int32Array(0); // ribbon point → particle index (-1: the transform)

  constructor(
    def: VfxParticleSystem,
    seed: number,
    nodeScale: [number, number, number],
    shapeMesh: ParticleShapeMesh | undefined,
  ) {
    this.def = def;
    this.local = def.simulationSpace === 'local';
    this.baseSeed = seed;
    this.shape = def.shape ? resolveShape(def.shape, shapeMesh) : undefined;
    this.sizeScaleLocal = (nodeScale[0] + nodeScale[1] + nodeScale[2]) / 3;
    if (def.trails) {
      this.trailPaths = def.trails.mode === 'particles' ? new TrailPaths() : undefined;
      this.trailWriter = new TrailWriter(def.trails);
    }
    this.reset();
  }

  reset(): void {
    this.random.reset(this.baseSeed);
    this.time = 0;
    this.arcPhase = 0;
    this.radiusPhase = 0;
    this.shapePhaseAt = 0;
    this.own.rate = 0;
    this.own.distance = 0;
    this.count = 0;
    this.nextId = 0;
    this.steps = 0;
    this.deaths.length = 0;
    this.trailPaths?.clear();
    this.prewarmPending = this.def.looping && this.def.prewarm;
    // Unity ignores the start delay of a prewarmed system
    const delayRandom = this.random.next();
    this.delay = this.prewarmPending
      ? 0
      : Math.max(0, evalCurve(this.def.startDelay, 0, delayRandom));
  }

  /**
   * No particle is alive and none will be emitted any more. A sub-emitter emits only from its
   * parents' particles: with none alive of its own it is done unless they emit again.
   */
  finished(emitting: boolean): boolean {
    if (this.count > 0 || (this.trailPaths?.paths.size ?? 0) > 0) return false;
    if (!emitting || this.subEmitter) return true;
    return !this.def.looping && this.time - this.delay >= this.def.duration;
  }

  /** Advances the system by one effect step of `dt` seconds. */
  step(dt: number, input: ParticleStepInput): void {
    if (this.prewarmPending) {
      this.prewarmPending = false;
      this.prewarm(dt, input);
    }
    this.deaths.length = 0;
    const sysDt = dt * this.def.simulationSpeed;
    if (sysDt <= 0) return;
    this.stepDt = sysDt;
    const e0 = this.time - this.delay;
    this.time += sysDt;
    const e1 = this.time - this.delay;

    mat4.getRotation(rotationCurrent, input.current);
    quat.normalize(rotationCurrent, rotationCurrent);
    quat.invert(rotationInverse, rotationCurrent);
    vec3.set(
      emitterVelocity,
      (input.current[12] - input.previous[12]) / sysDt,
      (input.current[13] - input.previous[13]) / sysDt,
      (input.current[14] - input.previous[14]) / sysDt,
    );
    vec3.set(this.origin, input.current[12], input.current[13], input.current[14]);
    mat4.copy(this.current, input.current);

    this.update(sysDt, e0);
    if (input.emitting && e1 > 0 && !this.subEmitter) this.emit(e0, e1, input, this.own, false);
    if (e1 > 0) this.advanceShapePhase(e1);
    if (this.trailPaths) this.layTrails(this.trailPaths, this.def.trails!);
  }

  /** The trail segments (TRAIL_SEGMENT records) the last write drew. */
  get trailInstances(): Float32Array | undefined {
    return this.trailWriter?.output();
  }

  get trailCount(): number {
    return this.trailWriter?.count ?? 0;
  }

  /** System seconds the last step covered. */
  get lastStepDt(): number {
    return this.stepDt;
  }

  /** Draws whether an event with probability `p` happens, from the system's stream. */
  chance(p: number): boolean {
    return p >= 1 || this.random.next() < p;
  }

  /**
   * Visits every live particle with its id, age and world position at the start and the end
   * of the last step (the start reconstructed from its last motion).
   */
  forEachParticle(
    visit: (id: number, age: number, previous: vec3, current: vec3, index: number) => void,
  ): void {
    const previous = vec3.create();
    const current = vec3.create();
    const dt = this.stepDt;
    for (let i = 0; i < this.count; i++) {
      const p = i * 3;
      vec3.set(current, this.position[p], this.position[p + 1], this.position[p + 2]);
      vec3.set(
        previous,
        current[0] - this.motion[p] * dt,
        current[1] - this.motion[p + 1] * dt,
        current[2] - this.motion[p + 2] * dt,
      );
      if (this.local) {
        vec3.transformMat4(current, current, this.current);
        vec3.transformMat4(previous, previous, this.current);
      }
      visit(this.ids[i], this.age[i], previous, current, i);
    }
  }

  /**
   * Birth sub-emission: the emitter `state` riding a parent particle of age `age` emits over
   * the parent's last step of `dt` seconds (its emission timeline runs on the particle's age),
   * moving from world `previous` to `current`.
   */
  emitBirth(
    state: EmitterState,
    age: number,
    dt: number,
    previous: vec3,
    current: vec3,
    parent: { particle: ParentParticle; inherit: SubEmitterInherit } | null = null,
  ): void {
    this.placeSubEmitter(previous, current);
    subParent = parent;
    this.emit(age - dt, age, subInput, state, true);
    subParent = null;
  }

  /** Particle `index` as a sub-emitter's children inherit it, into `out`. */
  readParent(index: number, out: ParentParticle): void {
    const def = this.def;
    const p = index * 3;
    const s = index * PARTICLE_RANDOMS;
    const t = Math.min(this.age[index] / this.lifetime[index], 1);
    const sol = def.sizeOverLifetime;
    const rSol = this.randoms[s + Salt.SizeOverLifetime];
    for (let k = 0; k < 3; k++) {
      out.rotation[k] = this.rotation[p + k];
      out.size[k] = this.startSize[p + k] * (sol ? evalCurve3(sol, k, t, rSol) : 1);
    }
    const c4 = index * 4;
    if (def.colorOverLifetime) {
      evalGradient(def.colorOverLifetime, t, this.randoms[s + Salt.ColorOverLifetime], color, 0);
      for (let k = 0; k < 4; k++) out.color[k] = this.startColor[c4 + k] * color[k];
    } else {
      for (let k = 0; k < 4; k++) out.color[k] = this.startColor[c4 + k];
    }
    out.remaining = 1 - t;
  }

  /**
   * Death (or collision) sub-emission at world `at`: Unity emits the first burst alone, once;
   * these conditions take no rate and no further bursts.
   */
  emitDeath(at: vec3): void {
    const burst = this.def.emission.bursts[0];
    if (!burst) return;
    this.placeSubEmitter(at, at);
    if (burst.probability < 1 && this.random.next() >= burst.probability) return;
    const count = Math.round(evalCurve(burst.count, 0, this.random.next()));
    for (let k = 0; k < count; k++) this.spawn(1, 0, subInput, k, count, true);
  }

  // The sub-emitter's pose in simulation space, moving from world `previous` to `current`: at
  // the parent particle, turned as the system's own node (world space) or not at all (local)
  private placeSubEmitter(previous: vec3, current: vec3): void {
    mat4.getRotation(rotationCurrent, this.current);
    quat.normalize(rotationCurrent, rotationCurrent);
    quat.invert(rotationInverse, rotationCurrent);
    const dt = this.stepDt > 0 ? this.stepDt : 1;
    vec3.set(
      emitterVelocity,
      (current[0] - previous[0]) / dt,
      (current[1] - previous[1]) / dt,
      (current[2] - previous[2]) / dt,
    );
    if (this.local) {
      mat4.invert(inverseCurrent, this.current);
      vec3.transformMat4(tmp, previous, inverseCurrent);
      mat4.fromTranslation(subInput.previous, tmp);
      vec3.transformMat4(tmp, current, inverseCurrent);
      mat4.fromTranslation(subInput.current, tmp);
    } else {
      mat4.fromRotationTranslation(subInput.previous, rotationCurrent, previous);
      mat4.fromRotationTranslation(subInput.current, rotationCurrent, current);
    }
  }

  private prewarm(dt: number, input: ParticleStepInput): void {
    // One whole duration, with the emitter standing where it is now
    const steps = Math.ceil(this.def.duration / (dt * this.def.simulationSpeed));
    const still: ParticleStepInput = {
      previous: input.current,
      current: input.current,
      emitting: true,
    };
    for (let i = 0; i < steps; i++) this.step(dt, still);
    this.trailPaths?.shift(-this.time);
    this.time = 0;
    // The passes made while prewarming stand at the new start
    this.shapePhaseAt = 0;
  }

  // The shape's speeds are passes per second; a shape that states none makes one
  private arcSpeed(tn: number): number {
    const speed = this.shape?.shape.arcSpeed;
    return speed ? evalCurve(speed, tn, 0.5) : 1;
  }

  private radiusSpeed(tn: number): number {
    const speed = this.shape?.shape.radiusSpeed;
    return speed ? evalCurve(speed, tn, 0.5) : 1;
  }

  // Carries the shape's passes from where they stand up to emitter time `e`
  private advanceShapePhase(e: number): void {
    const from = Math.max(this.shapePhaseAt, 0);
    const tn = this.normalizedTime(from);
    this.arcPhase += this.arcSpeed(tn) * (e - from);
    this.radiusPhase += this.radiusSpeed(tn) * (e - from);
    this.shapePhaseAt = e;
  }

  // Emitter normalized time of emitter time e: the position within the current loop
  private normalizedTime(e: number): number {
    const duration = this.def.duration;
    if (duration <= 0) return 0;
    if (this.def.looping) return (e - Math.floor(e / duration) * duration) / duration;
    return Math.min(Math.max(e / duration, 0), 1);
  }

  // ---------------------------------------------------------------- update

  private update(dt: number, e0: number): void {
    const def = this.def;
    const tn = this.normalizedTime(e0);
    const local = this.local;

    // Gravity is a world-space acceleration
    vec3.set(gravitySim, 0, -Physics.const.GRAVITY, 0);
    if (local) vec3.transformQuat(gravitySim, gravitySim, rotationInverse);
    const gravityOn = !isZeroCurve(def.gravityModifier);

    const vol = def.velocityOverLifetime;
    const volLinear =
      vol && !(isZeroCurve(vol.linear.x) && isZeroCurve(vol.linear.y) && isZeroCurve(vol.linear.z));
    const volOrbital =
      vol?.orbital &&
      !(isZeroCurve(vol.orbital.x) && isZeroCurve(vol.orbital.y) && isZeroCurve(vol.orbital.z));
    const volRadial = vol?.radial && !isZeroCurve(vol.radial);
    const force = def.forceOverLifetime;
    const limit = def.limitVelocityOverLifetime;
    const inherit = !local && def.inheritVelocity?.mode === 'current' ? def.inheritVelocity : null;
    const noise = def.noise;
    const rotOL = def.rotationOverLifetime;
    const rotBS = def.rotationBySpeed;
    // Orbit / radial center: the system origin plus the module's offset, in simulation space
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (!local && (volOrbital || volRadial)) {
      // World space: the emitter's current origin
      cx = this.origin[0];
      cy = this.origin[1];
      cz = this.origin[2];
    }
    const scroll = noise ? evalCurve(noise.scrollSpeed, tn, 0.5) * this.time : 0;

    const pos = this.position;
    const vel = this.velocity;
    const mot = this.motion;
    const rot = this.rotation;
    const nz = this.noise;
    const age = this.age;
    const life = this.lifetime;
    const rnd = this.randoms;
    let w = 0;
    for (let i = 0; i < this.count; i++) {
      const a = age[i] + dt;
      if (a >= life[i]) {
        if (this.recordDeaths) this.recordDeath(i);
        continue;
      }
      if (w !== i) this.move(i, w);
      age[w] = a;
      const p = w * 3;
      const s = w * PARTICLE_RANDOMS;
      const t = a / life[w];

      if (gravityOn) {
        const g = evalCurve(def.gravityModifier, tn, rnd[s + Salt.Gravity]) * dt;
        vel[p] += gravitySim[0] * g;
        vel[p + 1] += gravitySim[1] * g;
        vel[p + 2] += gravitySim[2] * g;
      }
      if (force) {
        const r = rnd[s + Salt.Force];
        vec3.set(tmp, evalCurve(force.x, t, r), evalCurve(force.y, t, r), evalCurve(force.z, t, r));
        this.toSimulationSpace(tmp, force.space);
        vel[p] += tmp[0] * dt;
        vel[p + 1] += tmp[1] * dt;
        vel[p + 2] += tmp[2] * dt;
      }

      // Animated velocity: added to the motion each step, never integrated into the base
      let ax = 0;
      let ay = 0;
      let az = 0;
      if (volLinear) {
        const r = rnd[s + Salt.VelocityOverLifetime];
        vec3.set(
          tmp,
          evalCurve(vol!.linear.x, t, r),
          evalCurve(vol!.linear.y, t, r),
          evalCurve(vol!.linear.z, t, r),
        );
        this.toSimulationSpace(tmp, vol!.space);
        ax += tmp[0];
        ay += tmp[1];
        az += tmp[2];
      }
      if (volOrbital || volRadial) {
        let ox = 0;
        let oy = 0;
        let oz = 0;
        if (vol!.offset) {
          const r = rnd[s + Salt.Orbital];
          ox = evalCurve(vol!.offset.x, t, r);
          oy = evalCurve(vol!.offset.y, t, r);
          oz = evalCurve(vol!.offset.z, t, r);
        }
        const rx = pos[p] - (cx + ox);
        const ry = pos[p + 1] - (cy + oy);
        const rz = pos[p + 2] - (cz + oz);
        if (volOrbital) {
          const r = rnd[s + Salt.Orbital];
          vec3.set(
            tmp,
            evalCurve(vol!.orbital!.x, t, r),
            evalCurve(vol!.orbital!.y, t, r),
            evalCurve(vol!.orbital!.z, t, r),
          );
          this.toSimulationSpace(tmp, vol!.space);
          vec3.cross(tmp, tmp, vec3.set(tmp2, rx, ry, rz));
          ax += tmp[0];
          ay += tmp[1];
          az += tmp[2];
        }
        if (volRadial) {
          const len = Math.hypot(rx, ry, rz);
          if (len > 1e-6) {
            const radial = evalCurve(vol!.radial!, t, rnd[s + Salt.Radial]) / len;
            ax += rx * radial;
            ay += ry * radial;
            az += rz * radial;
          }
        }
      }

      if (limit) {
        const r = rnd[s + Salt.LimitVelocity];
        const tx = vel[p] + ax;
        const ty = vel[p + 1] + ay;
        const tz = vel[p + 2] + az;
        if (limit.separateAxes) {
          for (let k = 0; k < 3; k++) {
            const cap = Math.abs(evalCurve3(limit.speed, k, t, r));
            const v = k === 0 ? tx : k === 1 ? ty : tz;
            if (Math.abs(v) > cap) {
              const target = Math.sign(v) * cap;
              vel[p + k] -= (v - target) * limit.dampen;
            }
          }
        } else {
          const speed = Math.hypot(tx, ty, tz);
          const cap = evalCurve3(limit.speed, 0, t, r);
          if (speed > cap && speed > 1e-6) {
            const reduced = speed - (speed - cap) * limit.dampen;
            const k = reduced / speed;
            vel[p] *= k;
            vel[p + 1] *= k;
            vel[p + 2] *= k;
          }
        }
        if (!isZeroCurve(limit.drag)) {
          let drag = evalCurve(limit.drag, t, rnd[s + Salt.Drag]);
          if (limit.multiplyDragBySize) {
            const size = Math.max(this.startSize[p], this.startSize[p + 1], this.startSize[p + 2]);
            drag *= size * size;
          }
          if (limit.multiplyDragByVelocity) drag *= Math.hypot(vel[p], vel[p + 1], vel[p + 2]);
          const k = Math.max(0, 1 - drag * dt);
          vel[p] *= k;
          vel[p + 1] *= k;
          vel[p + 2] *= k;
        }
      }

      let speedModifier = 1;
      if (vol?.speedModifier) {
        speedModifier = evalCurve(vol.speedModifier, t, rnd[s + Salt.SpeedModifier]);
      }
      let mx = (vel[p] + ax) * speedModifier;
      let my = (vel[p + 1] + ay) * speedModifier;
      let mz = (vel[p + 2] + az) * speedModifier;

      if (inherit) {
        const k = evalCurve(inherit.curve, t, rnd[s + Salt.InheritVelocity]);
        mx += emitterVelocity[0] * k;
        my += emitterVelocity[1] * k;
        mz += emitterVelocity[2] * k;
      }

      if (noise) {
        const r = rnd[s + Salt.NoiseStrength];
        const f = noise.frequency;
        const qx = pos[p] * f;
        const qy = pos[p + 1] * f;
        const qz = pos[p + 2] * f;
        const o = noise.octaves;
        const om = noise.octaveMultiplier;
        const os = noise.octaveScale;
        // Three decorrelated channels: the same field, sampled far apart
        nz[p] = fractalNoise(qx, qy, qz, scroll, o, om, os);
        nz[p + 1] = fractalNoise(qx + 31.416, qy + 47.853, qz + 12.793, scroll, o, om, os);
        nz[p + 2] = fractalNoise(qx + 71.337, qy + 3.172, qz + 59.611, scroll, o, om, os);
        const damping = noise.damping && f > 0 ? 1 / f : 1;
        const amount = evalCurve(noise.positionAmount, t, r) * damping;
        mx += nz[p] * evalCurve3(noise.strength, 0, t, r) * amount;
        my += nz[p + 1] * evalCurve3(noise.strength, 1, t, r) * amount;
        mz += nz[p + 2] * evalCurve3(noise.strength, 2, t, r) * amount;
        const spin = evalCurve(noise.rotationAmount, t, r);
        if (spin !== 0) rot[p + 2] += nz[p] * evalCurve3(noise.strength, 0, t, r) * spin * dt;
      }

      pos[p] += mx * dt;
      pos[p + 1] += my * dt;
      pos[p + 2] += mz * dt;
      mot[p] = mx;
      mot[p + 1] = my;
      mot[p + 2] = mz;

      if (rotOL) {
        const r = rnd[s + Salt.RotationOverLifetime];
        const k = this.flip[w] * dt;
        if (rotOL.separate) {
          rot[p] += evalCurve3(rotOL, 0, t, r) * k;
          rot[p + 1] += evalCurve3(rotOL, 1, t, r) * k;
        }
        rot[p + 2] += evalCurve3(rotOL, 2, t, r) * k;
      }
      if (rotBS) {
        const r = rnd[s + Salt.RotationBySpeed];
        const [lo, hi] = rotBS.range;
        const speed = Math.hypot(mx, my, mz);
        const u = hi > lo ? Math.min(Math.max((speed - lo) / (hi - lo), 0), 1) : 0;
        const k = this.flip[w] * dt;
        if (rotBS.curve.separate) {
          rot[p] += evalCurve3(rotBS.curve, 0, u, r) * k;
          rot[p + 1] += evalCurve3(rotBS.curve, 1, u, r) * k;
        }
        rot[p + 2] += evalCurve3(rotBS.curve, 2, u, r) * k;
      }
      w++;
    }
    this.count = w;
  }

  // Lays each trailed particle's position on its path (in world space for a local system whose
  // trails stay in the world), each point living a fraction of its particle's lifetime
  private layTrails(paths: TrailPaths, def: VfxTrails): void {
    const step = ++this.steps;
    const toWorld = this.local && def.worldSpace;
    for (let i = 0; i < this.count; i++) {
      const r = this.randoms[i * PARTICLE_RANDOMS + Salt.Trail];
      if (r >= def.ratio) continue;
      const path = paths.of(this.ids[i], r);
      path.seen = step;
      const p = i * 3;
      vec3.set(tmp, this.position[p], this.position[p + 1], this.position[p + 2]);
      if (toWorld) vec3.transformMat4(tmp, tmp, this.current);
      const life = this.lifetime[i];
      let span = evalCurve(def.lifetime, this.age[i] / life, r) * life;
      if (def.sizeAffectsLifetime) span *= this.startSize[p];
      TrailPaths.lay(path, tmp[0], tmp[1], tmp[2], this.time + span, def.minVertexDistance);
    }
    paths.sweep(this.time, step, def.dieWithParticles);
  }

  // A sub-emitted particle's start values taken from its parent (ParentParticle)
  private inheritParent(i: number, parent: ParentParticle, inherit: SubEmitterInherit): void {
    const p = i * 3;
    for (let k = 0; k < 3; k++) {
      if (inherit.rotation) this.rotation[p + k] += parent.rotation[k];
      if (inherit.size) this.startSize[p + k] *= parent.size[k];
    }
    if (inherit.color) for (let k = 0; k < 4; k++) this.startColor[i * 4 + k] *= parent.color[k];
    if (inherit.lifetime) {
      this.lifetime[i] = Math.max(this.lifetime[i] * parent.remaining, 1e-6);
      this.age[i] = Math.min(this.age[i], this.lifetime[i] * 0.999999);
    }
  }

  private recordDeath(i: number): void {
    const p = i * 3;
    vec3.set(tmp, this.position[p], this.position[p + 1], this.position[p + 2]);
    if (this.local) vec3.transformMat4(tmp, tmp, this.current);
    this.deaths.push(tmp[0], tmp[1], tmp[2]);
  }

  private toSimulationSpace(v: vec3, space: 'local' | 'world'): void {
    if (this.local && space === 'world') vec3.transformQuat(v, v, rotationInverse);
    else if (!this.local && space === 'local') vec3.transformQuat(v, v, rotationCurrent);
  }

  private move(from: number, to: number): void {
    const f3 = from * 3;
    const t3 = to * 3;
    for (let k = 0; k < 3; k++) {
      this.position[t3 + k] = this.position[f3 + k];
      this.velocity[t3 + k] = this.velocity[f3 + k];
      this.motion[t3 + k] = this.motion[f3 + k];
      this.rotation[t3 + k] = this.rotation[f3 + k];
      this.noise[t3 + k] = this.noise[f3 + k];
      this.startSize[t3 + k] = this.startSize[f3 + k];
    }
    const f4 = from * 4;
    const t4 = to * 4;
    for (let k = 0; k < 4; k++) this.startColor[t4 + k] = this.startColor[f4 + k];
    this.age[to] = this.age[from];
    this.ids[to] = this.ids[from];
    this.lifetime[to] = this.lifetime[from];
    this.flip[to] = this.flip[from];
    this.randoms.copyWithin(
      to * PARTICLE_RANDOMS,
      from * PARTICLE_RANDOMS,
      (from + 1) * PARTICLE_RANDOMS,
    );
  }

  // --------------------------------------------------------------- emission

  // Emits over emitter times [e0, e1) from the emitter `input` stands for, with `state`
  // carrying its fractional particles; `sub`: a sub-emitter's pose, in simulation space
  private emit(
    e0: number,
    e1: number,
    input: ParticleStepInput,
    state: EmitterState,
    sub: boolean,
  ): void {
    const def = this.def;
    const duration = def.duration;
    const stepLength = e1 - e0;
    const start = Math.max(e0, 0);
    const end = def.looping ? e1 : Math.min(e1, duration);
    if (end <= start || duration <= 0) return;
    const tn = this.normalizedTime(start);

    // Rate over time: a particle is born where the accumulator crosses an integer, so births
    // fall at the same emitter times whatever the step length
    const keys = this.emissionKeys;
    const rate = evalKeyedCurve(
      def.emission.rateOverTime,
      tn,
      this.random.next(),
      keys.rateOverTime,
      keys.rateOverTimeMin,
    );
    if (rate > 0) {
      const window = end - start;
      const before = state.rate;
      state.rate += rate * window;
      const n = Math.floor(state.rate);
      state.rate -= n;
      for (let k = 1; k <= n; k++) {
        const at = start + (k - before) / rate;
        this.spawn((at - e0) / stepLength, at, input, k - 1, n, sub);
      }
    }

    const perMetre = evalKeyedCurve(
      def.emission.rateOverDistance,
      tn,
      this.random.next(),
      keys.rateOverDistance,
      keys.rateOverDistanceMin,
    );
    if (perMetre > 0) {
      const distance = Math.hypot(
        input.current[12] - input.previous[12],
        input.current[13] - input.previous[13],
        input.current[14] - input.previous[14],
      );
      const before = state.distance;
      state.distance += distance * perMetre;
      const n = Math.floor(state.distance);
      state.distance -= n;
      for (let k = 1; k <= n; k++) {
        const u = (k - before) / (distance * perMetre);
        const at = start + (end - start) * u;
        this.spawn((at - e0) / stepLength, at, input, k - 1, n, sub);
      }
    }

    // Bursts, per loop of the emitter within [start, end)
    const bursts = def.emission.bursts;
    if (bursts.length === 0) return;
    const firstLoop = Math.floor(start / duration);
    const lastLoop = def.looping ? Math.ceil(end / duration) - 1 : 0;
    for (let loop = firstLoop; loop <= lastLoop; loop++) {
      const offset = loop * duration;
      const a = Math.max(start, offset) - offset;
      const b = Math.min(end, offset + duration) - offset;
      if (b <= a) continue;
      for (const burst of bursts) {
        const cycles = burst.cycles > 0 ? burst.cycles : Infinity;
        const interval = burst.interval > 0 ? burst.interval : 0;
        let c = interval > 0 ? Math.max(0, Math.ceil((a - burst.time) / interval - 1e-9)) : 0;
        for (; c < cycles; c++) {
          const at = burst.time + c * interval;
          if (at >= b || at >= duration) break;
          if (at >= a) this.fireBurst(burst, at + offset, e0, stepLength, input, sub);
          // Without an interval every cycle fires at once; an endless one fires once
          if (interval === 0 && cycles === Infinity) break;
        }
      }
    }
  }

  private fireBurst(
    burst: VfxParticleSystem['emission']['bursts'][number],
    at: number,
    e0: number,
    stepLength: number,
    input: ParticleStepInput,
    sub: boolean,
  ): void {
    if (burst.probability < 1 && this.random.next() >= burst.probability) return;
    const count = Math.round(evalCurve(burst.count, this.normalizedTime(at), this.random.next()));
    for (let k = 0; k < count; k++) {
      this.spawn((at - e0) / stepLength, at, input, k, count, sub);
    }
  }

  private grow(): boolean {
    const max = Math.max(1, this.def.maxParticles);
    if (this.capacity >= max) return false;
    const capacity = Math.min(max, Math.max(INITIAL_CAPACITY, this.capacity * 2));
    const grow3 = (a: Float32Array) => {
      const b = new Float32Array(capacity * 3);
      b.set(a);
      return b;
    };
    this.position = grow3(this.position);
    this.velocity = grow3(this.velocity);
    this.motion = grow3(this.motion);
    this.rotation = grow3(this.rotation);
    this.noise = grow3(this.noise);
    this.startSize = grow3(this.startSize);
    this.worldPosition = new Float32Array(capacity * 3);
    const startColor = new Float32Array(capacity * 4);
    startColor.set(this.startColor);
    this.startColor = startColor;
    const grow1 = (a: Float32Array) => {
      const b = new Float32Array(capacity);
      b.set(a);
      return b;
    };
    this.age = grow1(this.age);
    this.lifetime = grow1(this.lifetime);
    this.flip = grow1(this.flip);
    const ids = new Uint32Array(capacity);
    ids.set(this.ids);
    this.ids = ids;
    const randoms = new Float32Array(capacity * PARTICLE_RANDOMS);
    randoms.set(this.randoms);
    this.randoms = randoms;
    this.order = new Uint32Array(capacity);
    this.sortKey = new Float32Array(capacity);
    this.instances = new Float32Array(capacity * PARTICLE_INSTANCE_FLOATS);
    this.instanceView = this.instances.subarray(0, 0);
    this.capacity = capacity;
    return true;
  }

  /**
   * Births one particle at emitter time `at`, `u` of the way through the current step: placed
   * with the emitter where it stood at that moment, then advanced by the rest of the step. A
   * sub-emitter's pose (`sub`) is given in simulation space, so it places local particles too.
   */
  private spawn(
    u: number,
    at: number,
    input: ParticleStepInput,
    index: number,
    count: number,
    sub = false,
  ) {
    if (this.count >= this.capacity && !this.grow()) {
      // The values are drawn whether or not there is room, so a full pool does not shift
      // the stream of the particles that follow
      for (let k = 0; k < PARTICLE_RANDOMS; k++) this.random.next();
      return;
    }
    const def = this.def;
    const i = this.count++;
    const p = i * 3;
    this.ids[i] = this.nextId++;
    const tn = this.normalizedTime(at);
    const remaining = Math.max(0, 1 - u) * this.stepDt;

    const rnd = this.randoms;
    const s = i * PARTICLE_RANDOMS;
    for (let k = 0; k < PARTICLE_RANDOMS; k++) rnd[s + k] = this.random.next();
    const life = evalCurve(def.startLifetime, tn, rnd[s + Salt.Lifetime]);
    this.lifetime[i] = life > 0 ? life : 1e-6;
    this.age[i] = Math.min(remaining, this.lifetime[i] * 0.999999);

    const speed = evalCurve(def.startSpeed, tn, rnd[s + Salt.Speed]);
    // A sub-emitter's emission is timed by its parent particle's age
    const from = sub ? 0 : this.shapePhaseAt;
    sampleShape(
      this.shape,
      rnd,
      s,
      index,
      count,
      (sub ? 0 : this.arcPhase) + this.arcSpeed(tn) * (at - from),
      (sub ? 0 : this.radiusPhase) + this.radiusSpeed(tn) * (at - from),
      shapeOut,
    );
    const rSize = rnd[s + Salt.Size];
    for (let k = 0; k < 3; k++) {
      this.startSize[p + k] = def.startSize.separate
        ? evalCurve3(def.startSize, k, tn, rSize)
        : evalCurve(def.startSize.x, tn, rSize);
    }
    const flip = rnd[s + Salt.RotationFlip] < def.randomizeRotationDirection ? -1 : 1;
    this.flip[i] = flip;
    const rRot = rnd[s + Salt.Rotation];
    if (def.startRotation.separate) {
      for (let k = 0; k < 3; k++) {
        this.rotation[p + k] = evalCurve3(def.startRotation, k, tn, rRot) * flip;
      }
    } else {
      this.rotation[p] = 0;
      this.rotation[p + 1] = 0;
      this.rotation[p + 2] = evalCurve(def.startRotation.x, tn, rRot) * flip;
    }
    evalGradient(def.startColor, tn, rnd[s + Salt.Color], this.startColor, i * 4);
    if (sub && subParent) this.inheritParent(i, subParent.particle, subParent.inherit);

    vec3.set(tmp, shapeOut[0], shapeOut[1], shapeOut[2]);
    vec3.set(tmp2, shapeOut[3] * speed, shapeOut[4] * speed, shapeOut[5] * speed);
    if (!this.local || sub) {
      lerpMatrix(birthMatrix, input.previous, input.current, u);
      vec3.transformMat4(tmp, tmp, birthMatrix);
    }
    if (!this.local) {
      vec3.transformQuat(tmp2, tmp2, rotationCurrent);
      const inherit = def.inheritVelocity;
      if (inherit?.mode === 'initial') {
        const k = evalCurve(inherit.curve, 0, rnd[s + Salt.InheritVelocity]);
        vec3.scaleAndAdd(tmp2, tmp2, emitterVelocity, k);
      }
    }
    if (this.shape?.shape.alignToDirection && Math.hypot(shapeOut[3], shapeOut[4], shapeOut[5])) {
      // Turn the particle's +Z onto its start direction (mesh particles)
      const dx = shapeOut[3];
      const dy = shapeOut[4];
      const dz = shapeOut[5];
      this.rotation[p] += -Math.asin(Math.max(-1, Math.min(1, dy)));
      this.rotation[p + 1] += Math.atan2(dx, dz);
    }
    for (let k = 0; k < 3; k++) {
      this.velocity[p + k] = tmp2[k];
      this.motion[p + k] = tmp2[k];
      this.position[p + k] = tmp[k] + tmp2[k] * this.age[i];
      this.noise[p + k] = 0;
    }
  }

  // ------------------------------------------------------------------ write

  /** Writes the live particles as world-space instances; returns the instance view. */
  write(input: ParticleWriteInput): Float32Array {
    const n = this.count;
    if (n === 0) {
      this.instanceView = this.instances.subarray(0, 0);
      this.writeTrails(0, input.matrix);
      return this.instanceView;
    }
    const def = this.def;
    const m = input.matrix;
    const dt = input.remainder * def.simulationSpeed;
    const world = this.worldPosition;

    // World positions, bounds
    vec3.set(boundsMin, Infinity, Infinity, Infinity);
    vec3.set(boundsMax, -Infinity, -Infinity, -Infinity);
    for (let i = 0; i < n; i++) {
      const p = i * 3;
      vec3.set(
        tmp,
        this.position[p] + this.motion[p] * dt,
        this.position[p + 1] + this.motion[p + 1] * dt,
        this.position[p + 2] + this.motion[p + 2] * dt,
      );
      if (this.local) vec3.transformMat4(tmp, tmp, m);
      world[p] = tmp[0];
      world[p + 1] = tmp[1];
      world[p + 2] = tmp[2];
      vec3.min(boundsMin, boundsMin, tmp);
      vec3.max(boundsMax, boundsMax, tmp);
    }
    vec3.lerp(tmp, boundsMin, boundsMax, 0.5);
    this.center[0] = tmp[0];
    this.center[1] = tmp[1];
    this.center[2] = tmp[2];

    // Draw order
    const order = this.order;
    const sortMode = def.renderer.sortMode;
    for (let i = 0; i < n; i++) order[i] = sortMode === 'youngestFirst' ? n - 1 - i : i;
    if (sortMode === 'distance' && input.camera) {
      const c = input.camera;
      for (let i = 0; i < n; i++) {
        const p = i * 3;
        this.sortKey[i] = vec3.squaredDistance(
          vec3.set(tmp, world[p], world[p + 1], world[p + 2]),
          c,
        );
      }
      order.subarray(0, n).sort(this.byDistance);
    }

    const sizeScale =
      def.scalingMode === 'hierarchy'
        ? axisScale(m)
        : def.scalingMode === 'local'
          ? this.sizeScaleLocal * input.unit
          : input.unit;
    const sol = def.sizeOverLifetime;
    const col = def.colorOverLifetime;
    const sheet = def.textureSheet;
    const custom1 = def.customData?.custom1;
    const custom2 = def.customData?.custom2;
    const noise = def.noise;
    const out = this.instances;
    const rnd = this.randoms;
    mat3.fromMat4(linear, m);
    const F = PARTICLE_INSTANCE_FLOATS;
    const I = PARTICLE_INSTANCE;

    for (let j = 0; j < n; j++) {
      const i = order[j];
      const p = i * 3;
      const o = j * F;
      const s = i * PARTICLE_RANDOMS;
      const life = this.lifetime[i];
      const age = Math.min(this.age[i] + dt, life);
      const t = age / life;

      out[o + I.position] = world[p];
      out[o + I.position + 1] = world[p + 1];
      out[o + I.position + 2] = world[p + 2];

      let sizeMul = sizeScale;
      if (noise && !isZeroCurve(noise.sizeAmount)) {
        const amount = evalCurve(noise.sizeAmount, t, rnd[s + Salt.NoiseStrength]);
        sizeMul *= Math.max(0, 1 + this.noise[p] * amount);
      }
      const rSol = rnd[s + Salt.SizeOverLifetime];
      for (let k = 0; k < 3; k++) {
        const over = sol ? evalCurve3(sol, k, t, rSol) : 1;
        out[o + I.size + k] = this.startSize[p + k] * over * sizeMul;
      }

      out[o + I.rotation] = this.rotation[p];
      out[o + I.rotation + 1] = this.rotation[p + 1];
      out[o + I.rotation + 2] = this.rotation[p + 2];
      out[o + I.agePercent] = t;

      const c4 = i * 4;
      if (col) {
        evalGradient(col, t, rnd[s + Salt.ColorOverLifetime], color, 0);
        for (let k = 0; k < 4; k++) out[o + I.color + k] = this.startColor[c4 + k] * color[k];
      } else {
        for (let k = 0; k < 4; k++) out[o + I.color + k] = this.startColor[c4 + k];
      }

      vec3.set(tmp, this.motion[p], this.motion[p + 1], this.motion[p + 2]);
      if (this.local) vec3.transformMat3(tmp, tmp, linear);
      out[o + I.velocity] = tmp[0];
      out[o + I.velocity + 1] = tmp[1];
      out[o + I.velocity + 2] = tmp[2];

      out[o + I.frame] = sheet ? this.sheetFrame(sheet, t, rnd, s) : 0;
      this.writeCustom(custom1, t, rnd[s + Salt.Custom1], out, o + I.custom1);
      this.writeCustom(custom2, t, rnd[s + Salt.Custom2], out, o + I.custom2);
      out[o + I.random] = rnd[s + Salt.Random];
    }

    if (this.instanceView.length !== n * F) this.instanceView = out.subarray(0, n * F);
    this.writeTrails(n, m);
    return this.instanceView;
  }

  // The trails of this write's `n` instances: a particle's path runs from the particle (its
  // drawn position) back through the points it laid; a ribbon runs from the youngest particle
  // (or the system's transform) to the oldest. Width and color follow the particle as drawn.
  private writeTrails(n: number, m: mat4): void {
    const writer = this.trailWriter;
    if (!writer) return;
    const def = this.def.trails!;
    writer.reset();
    const F = PARTICLE_INSTANCE_FLOATS;
    const I = PARTICLE_INSTANCE;
    const out = this.instances;
    const world = this.worldPosition;
    if (this.instanceOf.length < n) this.instanceOf = new Int32Array(this.capacity);
    for (let j = 0; j < n; j++) this.instanceOf[this.order[j]] = j;

    const paths = this.trailPaths;
    if (paths) {
      const fromLocal = this.local && !def.worldSpace;
      for (let i = 0; i < n; i++) {
        const path = paths.paths.get(this.ids[i]);
        if (!path) continue;
        const o = this.instanceOf[i] * F;
        path.size = out[o + I.size];
        path.ageFraction = out[o + I.agePercent];
        for (let k = 0; k < 4; k++) path.color[k] = out[o + I.color + k];
        writer.begin();
        writer.add(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]);
        this.writePath(writer, path, fromLocal, m);
      }
      for (const path of paths.paths.values()) {
        if (path.alive) continue;
        writer.begin();
        this.writePath(writer, path, fromLocal, m);
      }
      return;
    }

    if (this.ribbonSource.length < n + 1) this.ribbonSource = new Int32Array(this.capacity + 1);
    const source = this.ribbonSource;
    let points = 0;
    writer.begin();
    if (def.attachRibbonsToTransform && writer.add(m[12], m[13], m[14])) source[points++] = -1;
    for (let i = n - 1; i >= 0; i--) {
      if (this.randoms[i * PARTICLE_RANDOMS + Salt.Trail] >= def.ratio) continue;
      if (writer.add(world[i * 3], world[i * 3 + 1], world[i * 3 + 2])) source[points++] = i;
    }
    const count = writer.measure();
    // The transform point takes the style of the particle next to it
    for (let k = 0; k < count; k++) {
      const i = source[k] >= 0 ? source[k] : count > 1 ? source[k + 1] : -1;
      if (i < 0) return;
      const o = this.instanceOf[i] * F;
      writer.stylePoint(
        k,
        this.randoms[i * PARTICLE_RANDOMS + Salt.Trail],
        out[o + I.size],
        out[o + I.agePercent],
        out,
        o + I.color,
      );
    }
    writer.write();
  }

  // Adds `path`'s points newest first after its head, then styles and writes the strip
  private writePath(writer: TrailWriter, path: TrailPath, fromLocal: boolean, m: mat4): void {
    const p = path.points;
    for (let k = p.length - 4; k >= 0; k -= 4) {
      vec3.set(tmp, p[k], p[k + 1], p[k + 2]);
      if (fromLocal) vec3.transformMat4(tmp, tmp, m);
      writer.add(tmp[0], tmp[1], tmp[2]);
    }
    const count = writer.measure();
    for (let k = 0; k < count; k++) {
      writer.stylePoint(k, path.random, path.size, path.ageFraction, path.color, 0);
    }
    writer.write();
  }

  private sheetFrame(
    sheet: NonNullable<VfxParticleSystem['textureSheet']>,
    t: number,
    rnd: Float32Array,
    s: number,
  ) {
    const tilesX = Math.max(1, sheet.tilesX);
    const tilesY = Math.max(1, sheet.tilesY);
    const frames = sheet.mode === 'singleRow' ? tilesX : tilesX * tilesY;
    const phase = t * Math.max(sheet.cycles, 0);
    const cyclePhase = phase >= 1 && phase === Math.floor(phase) ? 1 : phase - Math.floor(phase);
    let frame =
      evalCurve(sheet.frameOverTime, cyclePhase, rnd[s + Salt.SheetFrame]) * frames +
      evalCurve(sheet.startFrame, 0, rnd[s + Salt.SheetStartFrame]);
    frame = frame - Math.floor(frame / frames) * frames;
    if (frame > frames - 1e-4) frame = frames - 1e-4;
    if (sheet.mode === 'singleRow') {
      const row =
        sheet.rowMode === 'random'
          ? Math.min(Math.floor(rnd[s + Salt.SheetRow] * tilesY), tilesY - 1)
          : Math.min(Math.max(sheet.row, 0), tilesY - 1);
      frame += row * tilesX;
    }
    return frame;
  }

  private writeCustom(
    custom: NonNullable<VfxParticleSystem['customData']>['custom1'],
    t: number,
    r: number,
    out: Float32Array,
    o: number,
  ): void {
    if (!custom) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      return;
    }
    if (custom.mode === 'color') {
      evalGradient(custom.color, t, r, out, o);
      return;
    }
    for (let k = 0; k < 4; k++) {
      const c = custom.components[k];
      out[o + k] = c ? evalCurve(c, t, r) : 0;
    }
  }
}
