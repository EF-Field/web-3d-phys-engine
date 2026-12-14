import { Physics } from '@physics';
import type { VfxParticleSystem, VfxTrails } from '@renderer/assets/vfx/types';
import { PARTICLE_INSTANCE, PARTICLE_INSTANCE_FLOATS } from '@renderer/frame/types';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { evalCurve, evalCurve3, evalGradient, evalKeyedCurve, isZeroCurve } from './curves';
import { createParticleSystemKeys, type EmissionKeys, type ParticleSystemKeys } from './effectPose';
import {
  type ActiveForceField,
  type ActiveWindMotor,
  evaluateExternalForces,
} from './externalForces';
import { fractalNoise } from './noise';
import { PARTICLE_RANDOMS, ParticleRandom, Salt } from './random';
import type { ParticleEffectResources, ParticleShapeMesh } from '@renderer/assets/vfx/resources';
import { resolveShape, sampleShape, type ResolvedShape, type ShapeTexture } from './shape';
import { type TrailPath, TrailPaths, TrailWriter } from './trails';

const INITIAL_CAPACITY = 64;

/** What the effect hands a system for one fixed step. */
export interface ParticleStepInput {
  // The system's world matrix at the start and the end of the step
  previous: mat4;
  current: mat4;
  // Emission is on (the effect has not been told to stop emitting)
  emitting: boolean;
  // Custom simulation space node world matrices (`simulationSpace === 'custom'`)
  spacePrevious?: mat4;
  spaceCurrent?: mat4;
  // Active force fields and wind motors for systems with `externalForces`
  forceFields?: readonly ActiveForceField[];
  windMotors?: readonly ActiveWindMotor[];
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
  // The system's simulation-space world matrix now (`custom` node when `simulationSpace === 'custom'`)
  matrix: mat4;
  // Live node local scale (x, y, z) from EffectPose / VfxNode, used by scalingMode === 'local'
  localScale?: [number, number, number];
  // Simulated time not yet covered by a whole step, in effect seconds (positions and ages are
  // extrapolated by it, so a frame between two steps does not show the older one)
  remainder: number;
  camera: vec3 | undefined;
  /** Normalized camera forward vector in world space for Unity ByDepth view-Z sorting. */
  cameraForward?: vec3;
  /** Normalized camera right vector in world space for `allowRoll === false` unrolling. */
  cameraRight?: vec3;
  /** Normalized camera up vector in world space for `allowRoll === false` unrolling. */
  cameraUp?: vec3;
  /** Host scale in simulation metres per authored unit. */
  unit?: number;
}

// Scratch, shared by every system: the simulation is single-threaded and never re-entrant
const shapeOut = new Float32Array(10);
const birthMatrix = mat4.create();
const emitterBirthMatrix = mat4.create();
const spaceBirthMatrix = mat4.create();
const invSpaceBirthMatrix = mat4.create();
const rotationCurrent = quat.create();
const rotationInverse = quat.create();
const rotationEmitter = quat.create();
const rotationEmitterInv = quat.create();
const gravitySim = vec3.create();
const tmp = vec3.create();
const tmp2 = vec3.create();
const extPos = vec3.create();
const extVel = vec3.create();
const extAccel = vec3.create();
const facingToward = vec3.create();
const facingRight = vec3.create();
const facingUp = vec3.create();
const uCrossR = vec3.create();
const color = new Float32Array(4);
const speedColor = new Float32Array(4);
const emitterVelocity = vec3.create();
const subInput: ParticleStepInput = {
  previous: mat4.create(),
  current: mat4.create(),
  emitting: true,
};
const inverseCurrent = mat4.create();
const scaleOut = vec3.create();
const writeScale = vec3.create();
const SOL_SALTS = [Salt.SizeOverLifetime, Salt.SizeOverLifetimeY, Salt.SizeOverLifetimeZ] as const;
const SBS_SALTS = [Salt.SizeBySpeed, Salt.SizeBySpeedY, Salt.SizeBySpeedZ] as const;
const ROT_OL_SALTS = [
  Salt.RotationOverLifetime,
  Salt.RotationOverLifetimeY,
  Salt.RotationOverLifetimeZ,
] as const;
const ROT_BS_SALTS = [Salt.RotationBySpeed, Salt.RotationBySpeedY, Salt.RotationBySpeedZ] as const;
const LIMIT_SALTS = [Salt.LimitVelocity, Salt.LimitVelocityY, Salt.LimitVelocityZ] as const;
const NOISE_STR_SALTS = [Salt.NoiseStrength, Salt.NoiseStrengthY, Salt.NoiseStrengthZ] as const;
const NOISE_REMAP_SALTS = [Salt.NoiseRemapX, Salt.NoiseRemapY, Salt.NoiseRemapZ] as const;
const CUSTOM1_SALTS = [Salt.Custom1, Salt.Custom1Y, Salt.Custom1Z, Salt.Custom1W] as const;
const CUSTOM2_SALTS = [Salt.Custom2, Salt.Custom2Y, Salt.Custom2Z, Salt.Custom2W] as const;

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

function signedScale3(m: mat4, out: vec3): vec3 {
  mat4.getScaling(out, m);
  // mat4.getScaling takes column norms (always positive); reflect X if upper-3x3 is improper
  if (mat3.determinant(mat3.fromMat4(linear, m)) < 0) out[0] = -out[0];
  return out;
}

function speedFraction(speed: number, range: readonly [number, number]): number {
  const [lo, hi] = range;
  return hi > lo ? Math.min(Math.max((speed - lo) / (hi - lo), 0), 1) : 0;
}

function computeBillboardUnrollDelta(towardViewer: vec3, basisRight: vec3, basisUp: vec3): number {
  // Align billboard local X with normalize(cross(worldUp, towardViewer)) to remove camera roll.
  const ux = towardViewer[2];
  const uz = -towardViewer[0];
  const len = Math.hypot(ux, uz);
  if (len < 1e-4) return 0;
  const rx = ux / len;
  const rz = uz / len;
  return Math.atan2(rx * basisUp[0] + rz * basisUp[2], rx * basisRight[0] + rz * basisRight[2]);
}

function buildMeshCdf(
  meshes: { mesh: string; weight: number }[] | undefined,
): Float32Array | undefined {
  if (!meshes || meshes.length <= 1) return undefined;
  const cdf = new Float32Array(meshes.length);
  let total = 0;
  for (let i = 0; i < meshes.length; i++) {
    const w = Math.max(0, meshes[i].weight);
    total += w;
    cdf[i] = total;
  }
  if (total > 0) {
    for (let i = 0; i < meshes.length; i++) cdf[i] /= total;
    cdf[meshes.length - 1] = 1;
  } else {
    for (let i = 0; i < meshes.length; i++) cdf[i] = (i + 1) / meshes.length;
  }
  return cdf;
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
  readonly custom: boolean;
  readonly inLocalFrame: boolean;
  private readonly baseSeed: number;
  private readonly random = new ParticleRandom();
  private readonly shape: ResolvedShape | undefined;
  private readonly nodeScaleLocal: [number, number, number];
  private readonly meshCdf: Float32Array | undefined;

  // Emitter
  private time = 0; // system seconds since the effect started (simulationSpeed applied)
  private delay = 0;
  private noiseScroll = 0;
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
  // Additional ParticleSystem clip channels (VfxNodeTrack.particleSystem); NaN where unkeyed
  readonly psKeys: ParticleSystemKeys = createParticleSystemKeys();
  private prewarmPending = false;
  private stepDt = 0; // system seconds of the step being simulated
  private emitterSpeedWorld = 0; // true world emitter speed in m/s for lifetimeByEmitterSpeed
  // The emitter's world origin at the end of the step (the world-space orbit / radial center)
  private readonly origin = vec3.create();
  // The simulation frame's world matrix at the end of the last step (`custom` node when custom)
  private readonly current = mat4.create();
  private readonly emitterCurrent = mat4.create();
  private activeForceFields: readonly ActiveForceField[] | undefined;
  private activeWindMotors: readonly ActiveWindMotor[] | undefined;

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
  private noise = new Float32Array(0); // 3, last raw/remapped noise sample
  private startSize = new Float32Array(0); // 3
  private birthScale = new Float32Array(0); // 3, world-space hierarchy scale captured at birth
  private startColor = new Float32Array(0); // 4
  private age = new Float32Array(0);
  private ids = new Uint32Array(0); // birth serial, identifies a particle across compaction
  private lifetime = new Float32Array(0);
  private flip = new Float32Array(0); // ±1, randomizeRotationDirection
  private meshIndex = new Uint16Array(0); // index into renderer.meshes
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
    shapeTextures?: ParticleEffectResources['shapeTextures'],
  ) {
    this.def = def;
    this.local = def.simulationSpace === 'local';
    this.custom =
      def.simulationSpace === 'custom' &&
      def.customSimulationSpaceNode !== undefined &&
      def.customSimulationSpaceNode >= 0;
    this.inLocalFrame = this.local || this.custom;
    this.baseSeed = seed;
    const shapeTexture: ShapeTexture | undefined =
      def.shape?.texture && shapeTextures ? shapeTextures[def.shape.texture] : undefined;
    this.shape = def.shape ? resolveShape(def.shape, shapeMesh, shapeTexture) : undefined;
    this.nodeScaleLocal = [nodeScale[0], nodeScale[1], nodeScale[2]];
    this.meshCdf = def.renderer.mode === 'mesh' ? buildMeshCdf(def.renderer.meshes) : undefined;
    if (def.trails) {
      this.trailPaths = def.trails.mode === 'particles' ? new TrailPaths() : undefined;
      this.trailWriter = new TrailWriter(def.trails);
    }
    this.reset();
  }

  get meshCount(): number {
    return this.meshCdf ? this.meshCdf.length : 1;
  }

  reset(): void {
    this.random.reset(this.baseSeed);
    this.time = 0;
    this.noiseScroll = 0;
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
    const tnStep = this.normalizedTime(Math.max(e0, 0));
    if (this.def.noise) {
      this.noiseScroll += evalCurve(this.def.noise.scrollSpeed, tnStep, 0.5) * sysDt;
    }

    const spaceCurr = this.custom && input.spaceCurrent ? input.spaceCurrent : input.current;
    mat4.getRotation(rotationCurrent, spaceCurr);
    quat.normalize(rotationCurrent, rotationCurrent);
    quat.invert(rotationInverse, rotationCurrent);
    mat4.getRotation(rotationEmitter, input.current);
    quat.normalize(rotationEmitter, rotationEmitter);
    quat.invert(rotationEmitterInv, rotationEmitter);
    const dx = input.current[12] - input.previous[12];
    const dy = input.current[13] - input.previous[13];
    const dz = input.current[14] - input.previous[14];
    this.emitterSpeedWorld = dt > 0 ? Math.hypot(dx, dy, dz) / dt : 0;
    vec3.set(emitterVelocity, dx / sysDt, dy / sysDt, dz / sysDt);
    vec3.set(this.origin, input.current[12], input.current[13], input.current[14]);
    mat4.copy(this.current, spaceCurr);
    mat4.copy(this.emitterCurrent, input.current);
    this.activeForceFields = input.forceFields;
    this.activeWindMotors = input.windMotors;

    this.update(sysDt, e0);
    if (input.emitting && e1 > 0 && !this.subEmitter)
      this.emit(e0, e1, input, this.own, false, sysDt);
    if (e1 > 0) this.advanceShapePhase(e1);
    if (this.trailPaths) this.layTrails(this.trailPaths, this.def.trails!);
    this.activeForceFields = undefined;
    this.activeWindMotors = undefined;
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
      if (this.inLocalFrame) {
        vec3.transformMat4(current, current, this.current);
        vec3.transformMat4(previous, previous, this.current);
      }
      visit(this.ids[i], this.age[i], previous, current, i);
    }
  }

  /**
   * Sub-emitter step (Birth or Death): the emitter `state` riding a parent particle / death site
   * emits over [prevElapsed, nextElapsed] in parent seconds (applying this child's own
   * `simulationSpeed` and `startDelay`), moving from world `previous` to `current`.
   */
  emitSubEmitterStep(
    state: EmitterState,
    prevElapsed: number,
    nextElapsed: number,
    previous: vec3,
    current: vec3,
    parent: { particle: ParentParticle; inherit: SubEmitterInherit } | null = null,
  ): void {
    const speed = this.def.simulationSpeed;
    const stepDt = (nextElapsed - prevElapsed) * speed;
    if (stepDt <= 0) return;
    const e0 = prevElapsed * speed - this.delay;
    const e1 = nextElapsed * speed - this.delay;
    if (e1 <= 0) return;
    this.placeSubEmitter(previous, current, stepDt);
    subParent = parent;
    this.emit(e0, e1, subInput, state, true, stepDt);
    subParent = null;
  }

  /**
   * Whether a sub-emitter rider at `elapsed` parent seconds has finished its non-looping window
   * (past `startDelay + duration`).
   */
  subEmitterDone(elapsed: number): boolean {
    if (this.def.looping) return false;
    return elapsed * this.def.simulationSpeed - this.delay >= this.def.duration;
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
    this.emitSubEmitterStep(state, age - dt, age, previous, current, parent);
  }

  /** Particle `index` as a sub-emitter's children inherit it, into `out`. */
  readParent(index: number, out: ParentParticle): void {
    const def = this.def;
    const p = index * 3;
    const s = index * PARTICLE_RANDOMS;
    const t = Math.min(this.age[index] / this.lifetime[index], 1);
    const speed = Math.hypot(this.motion[p], this.motion[p + 1], this.motion[p + 2]);
    const sol = def.sizeOverLifetime;
    const sbs = def.sizeBySpeed;
    const uSbs = sbs ? speedFraction(speed, sbs.range) : 0;
    for (let k = 0; k < 3; k++) {
      out.rotation[k] = this.rotation[p + k];
      const rSol = sol?.separate
        ? this.randoms[s + SOL_SALTS[k]]
        : this.randoms[s + Salt.SizeOverLifetime];
      const rSbs = sbs?.curve.separate
        ? this.randoms[s + SBS_SALTS[k]]
        : this.randoms[s + Salt.SizeBySpeed];
      out.size[k] =
        this.startSize[p + k] *
        (sol ? evalCurve3(sol, k, t, rSol) : 1) *
        (sbs ? evalCurve3(sbs.curve, k, uSbs, rSbs) : 1);
    }
    const c4 = index * 4;
    for (let k = 0; k < 4; k++) out.color[k] = this.startColor[c4 + k];
    if (def.colorOverLifetime) {
      evalGradient(def.colorOverLifetime, t, this.randoms[s + Salt.ColorOverLifetime], color, 0);
      for (let k = 0; k < 4; k++) out.color[k] *= color[k];
    }
    if (def.colorBySpeed) {
      evalGradient(
        def.colorBySpeed.color,
        speedFraction(speed, def.colorBySpeed.range),
        this.randoms[s + Salt.ColorBySpeed],
        speedColor,
        0,
      );
      for (let k = 0; k < 4; k++) out.color[k] *= speedColor[k];
    }
    out.remaining = 1 - t;
  }

  /**
   * Direct single-burst death emission at world `at` (kept for standalone callers; effect-level
   * Death sub-emitters run full rider lifecycles via `emitSubEmitterStep`).
   */
  emitDeath(at: vec3): void {
    const burst = this.def.emission.bursts[0];
    if (!burst) return;
    this.placeSubEmitter(at, at, this.stepDt > 0 ? this.stepDt : 1);
    if (burst.probability < 1 && this.random.next() >= burst.probability) return;
    const count = Math.round(evalCurve(burst.count, 0, this.random.next()));
    for (let k = 0; k < count; k++) this.spawn(1, 0, subInput, k, count, true, this.stepDt);
  }

  // The sub-emitter's pose in simulation space, moving from world `previous` to `current`: at
  // the parent particle, turned as the system's own node (world space) or not at all (local)
  private placeSubEmitter(
    previous: vec3,
    current: vec3,
    dt = this.stepDt > 0 ? this.stepDt : 1,
  ): void {
    mat4.getRotation(rotationCurrent, this.current);
    quat.normalize(rotationCurrent, rotationCurrent);
    quat.invert(rotationInverse, rotationCurrent);
    quat.copy(rotationEmitter, rotationCurrent);
    quat.copy(rotationEmitterInv, rotationInverse);
    const invDt = dt > 0 ? dt : 1;
    this.emitterSpeedWorld =
      Math.hypot(current[0] - previous[0], current[1] - previous[1], current[2] - previous[2]) /
      invDt;
    vec3.set(
      emitterVelocity,
      (current[0] - previous[0]) / invDt,
      (current[1] - previous[1]) / invDt,
      (current[2] - previous[2]) / invDt,
    );
    if (this.inLocalFrame) {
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
    const inLocal = this.inLocalFrame;
    const ringMode = def.ringBufferMode ?? 'disabled';
    const [ringLo, ringHi] = def.ringBufferLoopRange ?? [0, 1];
    const loopStartFrac = Math.max(0, Math.min(1, ringLo));
    const loopEndFrac = Math.max(loopStartFrac, Math.min(1, ringHi));

    // Gravity is a world-space acceleration
    vec3.set(gravitySim, 0, -Physics.const.GRAVITY, 0);
    if (inLocal) vec3.transformQuat(gravitySim, gravitySim, rotationInverse);
    const gravityOn = !isZeroCurve(def.gravityModifier);

    const psKeys = this.psKeys;
    const hasKeyedForce =
      !Number.isNaN(psKeys.forceOverLifetime[0]) ||
      !Number.isNaN(psKeys.forceOverLifetime[1]) ||
      !Number.isNaN(psKeys.forceOverLifetime[2]);
    const hasKeyedLimit =
      !Number.isNaN(psKeys.limitSpeed[0]) ||
      !Number.isNaN(psKeys.limitSpeed[1]) ||
      !Number.isNaN(psKeys.limitSpeed[2]);
    const hasKeyedRotOL =
      !Number.isNaN(psKeys.rotationOverLifetime[0]) ||
      !Number.isNaN(psKeys.rotationOverLifetime[1]) ||
      !Number.isNaN(psKeys.rotationOverLifetime[2]);

    const vol = def.velocityOverLifetime;
    const volLinear =
      vol && !(isZeroCurve(vol.linear.x) && isZeroCurve(vol.linear.y) && isZeroCurve(vol.linear.z));
    const volOrbital =
      vol?.orbital &&
      !(isZeroCurve(vol.orbital.x) && isZeroCurve(vol.orbital.y) && isZeroCurve(vol.orbital.z));
    const volRadial = vol?.radial && !isZeroCurve(vol.radial);
    const force = def.forceOverLifetime;
    const limit = def.limitVelocityOverLifetime;
    const inherit =
      !inLocal && def.inheritVelocity?.mode === 'current' ? def.inheritVelocity : null;
    const noise = def.noise;
    const rotOL = def.rotationOverLifetime;
    const rotBS = def.rotationBySpeed;
    const ext = def.externalForces;
    const extOn =
      ext !== undefined &&
      ext.multiplier !== 0 &&
      ((this.activeForceFields?.length ?? 0) > 0 || (this.activeWindMotors?.length ?? 0) > 0);
    // Orbit / radial center: the emitter origin in simulation space
    let cx = 0;
    let cy = 0;
    let cz = 0;
    if (this.custom && (volOrbital || volRadial)) {
      mat4.invert(inverseCurrent, this.current);
      vec3.transformMat4(tmp, this.origin, inverseCurrent);
      cx = tmp[0];
      cy = tmp[1];
      cz = tmp[2];
    } else if (!inLocal && (volOrbital || volRadial)) {
      cx = this.origin[0];
      cy = this.origin[1];
      cz = this.origin[2];
    }
    const scroll = this.noiseScroll;
    const liveScaleDrag =
      limit?.multiplyDragBySize || extOn
        ? this.resolveScale(this.current, undefined, scaleOut)
        : scaleOut;
    if (inLocal && extOn) mat3.fromMat4(linear, this.current);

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
      let a = age[i] + dt;
      if (ringMode === 'loopUntilReplaced') {
        const loopStart = loopStartFrac * life[i];
        const loopEnd = loopEndFrac * life[i];
        if (a >= loopEnd) {
          const span = loopEnd - loopStart;
          a = span > 1e-6 ? loopStart + ((a - loopStart) % span) : loopStart;
        }
      } else if (a >= life[i]) {
        if (ringMode === 'pauseUntilReplaced') {
          a = life[i];
        } else {
          if (this.recordDeaths) this.recordDeath(i);
          continue;
        }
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
      if (force || hasKeyedForce) {
        const kx = Number.isNaN(psKeys.forceOverLifetime[0]) ? 0 : psKeys.forceOverLifetime[0];
        const ky = Number.isNaN(psKeys.forceOverLifetime[1]) ? 0 : psKeys.forceOverLifetime[1];
        const kz = Number.isNaN(psKeys.forceOverLifetime[2]) ? 0 : psKeys.forceOverLifetime[2];
        vec3.set(
          tmp,
          force
            ? evalKeyedCurve(
                force.x,
                t,
                rnd[s + Salt.Force],
                psKeys.forceOverLifetime[0],
                Number.NaN,
              )
            : kx,
          force
            ? evalKeyedCurve(
                force.y,
                t,
                rnd[s + Salt.ForceY],
                psKeys.forceOverLifetime[1],
                Number.NaN,
              )
            : ky,
          force
            ? evalKeyedCurve(
                force.z,
                t,
                rnd[s + Salt.ForceZ],
                psKeys.forceOverLifetime[2],
                Number.NaN,
              )
            : kz,
        );
        this.toSimulationSpace(tmp, force?.space ?? 'local');
        vel[p] += tmp[0] * dt;
        vel[p + 1] += tmp[1] * dt;
        vel[p + 2] += tmp[2] * dt;
      }
      if (extOn) {
        vec3.set(extPos, pos[p], pos[p + 1], pos[p + 2]);
        vec3.set(extVel, vel[p], vel[p + 1], vel[p + 2]);
        if (inLocal) {
          vec3.transformMat4(extPos, extPos, this.current);
          vec3.transformMat3(extVel, extVel, linear);
        }
        const sx = Math.abs(this.particleAxisSize(w, 0, t, liveScaleDrag[0]));
        const sy = Math.abs(this.particleAxisSize(w, 1, t, liveScaleDrag[1]));
        const sz = Math.abs(this.particleAxisSize(w, 2, t, liveScaleDrag[2]));
        const velScale = evaluateExternalForces(
          extPos,
          extVel,
          Math.max(sx, sy, sz),
          ext!.multiplier,
          dt,
          this.activeForceFields,
          this.activeWindMotors,
          extAccel,
        );
        if (inLocal) vec3.transformQuat(extAccel, extAccel, rotationInverse);
        vel[p] = (vel[p] + extAccel[0] * dt) * velScale;
        vel[p + 1] = (vel[p + 1] + extAccel[1] * dt) * velScale;
        vel[p + 2] = (vel[p + 2] + extAccel[2] * dt) * velScale;
      }

      // Animated velocity: added to the motion each step, never integrated into the base
      let ax = 0;
      let ay = 0;
      let az = 0;
      if (volLinear) {
        vec3.set(
          tmp,
          evalCurve(vol!.linear.x, t, rnd[s + Salt.VelocityOverLifetime]),
          evalCurve(vol!.linear.y, t, rnd[s + Salt.VolLinearY]),
          evalCurve(vol!.linear.z, t, rnd[s + Salt.VolLinearZ]),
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
          vec3.set(
            tmp,
            evalCurve(vol!.offset.x, t, rnd[s + Salt.VolOffsetX]),
            evalCurve(vol!.offset.y, t, rnd[s + Salt.VolOffsetY]),
            evalCurve(vol!.offset.z, t, rnd[s + Salt.VolOffsetZ]),
          );
          this.toSimulationSpace(tmp, vol!.space);
          ox = tmp[0];
          oy = tmp[1];
          oz = tmp[2];
        }
        const rx = pos[p] - (cx + ox);
        const ry = pos[p + 1] - (cy + oy);
        const rz = pos[p + 2] - (cz + oz);
        if (volOrbital) {
          vec3.set(
            tmp,
            evalCurve(vol!.orbital!.x, t, rnd[s + Salt.Orbital]),
            evalCurve(vol!.orbital!.y, t, rnd[s + Salt.VolOrbitalY]),
            evalCurve(vol!.orbital!.z, t, rnd[s + Salt.VolOrbitalZ]),
          );
          this.toSimulationSpace(tmp, vol!.space);
          // Rodrigues circular rotation avoids Euler outward spiral on fast orbits
          const wLen = Math.hypot(tmp[0], tmp[1], tmp[2]);
          const theta = wLen * dt;
          if (theta > 1e-7) {
            const ux = tmp[0] / wLen;
            const uy = tmp[1] / wLen;
            const uz = tmp[2] / wLen;
            const cosT = Math.cos(theta);
            const sinT = Math.sin(theta);
            const uDotR = ux * rx + uy * ry + uz * rz;
            uCrossR[0] = uy * rz - uz * ry;
            uCrossR[1] = uz * rx - ux * rz;
            uCrossR[2] = ux * ry - uy * rx;
            const oneMinusCos = 1 - cosT;
            const rotX = rx * cosT + uCrossR[0] * sinT + ux * uDotR * oneMinusCos;
            const rotY = ry * cosT + uCrossR[1] * sinT + uy * uDotR * oneMinusCos;
            const rotZ = rz * cosT + uCrossR[2] * sinT + uz * uDotR * oneMinusCos;
            ax += (rotX - rx) / dt;
            ay += (rotY - ry) / dt;
            az += (rotZ - rz) / dt;
          }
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
        const tx = vel[p] + ax;
        const ty = vel[p + 1] + ay;
        const tz = vel[p + 2] + az;
        if (limit.separateAxes) {
          vec3.set(tmp, tx, ty, tz);
          this.fromSimulationSpace(tmp, limit.space);
          let clamped = false;
          tmp2[0] = tmp2[1] = tmp2[2] = 0;
          for (let k = 0; k < 3; k++) {
            const rawCap = evalCurve3(limit.speed, k, t, rnd[s + LIMIT_SALTS[k]]);
            const cap = Math.abs(
              hasKeyedLimit && !Number.isNaN(psKeys.limitSpeed[k])
                ? evalKeyedCurve(
                    limit.speed.separate
                      ? k === 0
                        ? limit.speed.x
                        : k === 1
                          ? limit.speed.y
                          : limit.speed.z
                      : limit.speed.x,
                    t,
                    rnd[s + LIMIT_SALTS[k]],
                    psKeys.limitSpeed[k],
                    Number.NaN,
                  )
                : rawCap,
            );
            const v = tmp[k];
            if (Math.abs(v) > cap) {
              tmp2[k] = -(v - Math.sign(v) * cap) * limit.dampen;
              clamped = true;
            }
          }
          if (clamped) {
            this.toSimulationSpace(tmp2, limit.space);
            vel[p] += tmp2[0];
            vel[p + 1] += tmp2[1];
            vel[p + 2] += tmp2[2];
          }
        } else {
          const speed = Math.hypot(tx, ty, tz);
          const cap =
            hasKeyedLimit && !Number.isNaN(psKeys.limitSpeed[0])
              ? evalKeyedCurve(
                  limit.speed.x,
                  t,
                  rnd[s + Salt.LimitVelocity],
                  psKeys.limitSpeed[0],
                  Number.NaN,
                )
              : evalCurve3(limit.speed, 0, t, rnd[s + Salt.LimitVelocity]);
          if (speed > cap && speed > 1e-6) {
            const excess = ((speed - cap) * limit.dampen) / speed;
            vel[p] -= tx * excess;
            vel[p + 1] -= ty * excess;
            vel[p + 2] -= tz * excess;
          }
        }
        if (!isZeroCurve(limit.drag)) {
          let drag = evalCurve(limit.drag, t, rnd[s + Salt.Drag]);
          if (limit.multiplyDragBySize) {
            const sx = Math.abs(this.particleAxisSize(w, 0, t, liveScaleDrag[0]));
            const sy = Math.abs(this.particleAxisSize(w, 1, t, liveScaleDrag[1]));
            const sz = Math.abs(this.particleAxisSize(w, 2, t, liveScaleDrag[2]));
            const size = Math.max(sx, sy, sz);
            drag *= size * size;
          }
          if (limit.multiplyDragByVelocity) {
            drag *= Math.hypot(vel[p] + ax, vel[p + 1] + ay, vel[p + 2] + az);
          }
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
        const f = noise.frequency;
        const qx = pos[p] * f;
        const qy = pos[p + 1] * f;
        const qz = pos[p + 2] * f;
        const o = noise.octaves;
        const om = noise.octaveMultiplier;
        const os = noise.octaveScale;
        const quality = noise.quality ?? 2;
        // Three decorrelated channels matching quality (1D, 2D, 3D)
        let n0 = fractalNoise(qx, qy, qz, scroll, o, om, os, quality);
        let n1 = fractalNoise(qx + 31.416, qy + 47.853, qz + 12.793, scroll, o, om, os, quality);
        let n2 = fractalNoise(qx + 71.337, qy + 3.172, qz + 59.611, scroll, o, om, os, quality);
        if (noise.remapEnabled && noise.remap) {
          const rm0 = rnd[s + Salt.NoiseRemapX];
          const rm1 = noise.separateAxes ? rnd[s + Salt.NoiseRemapY] : rm0;
          const rm2 = noise.separateAxes ? rnd[s + Salt.NoiseRemapZ] : rm0;
          n0 = evalCurve3(noise.remap, 0, Math.min(Math.max(n0 * 0.5 + 0.5, 0), 1), rm0);
          n1 = evalCurve3(noise.remap, 1, Math.min(Math.max(n1 * 0.5 + 0.5, 0), 1), rm1);
          n2 = evalCurve3(noise.remap, 2, Math.min(Math.max(n2 * 0.5 + 0.5, 0), 1), rm2);
        }
        nz[p] = n0;
        nz[p + 1] = n1;
        nz[p + 2] = n2;
        const str0 = evalCurve3(noise.strength, 0, t, rnd[s + Salt.NoiseStrength]);
        const str1 = noise.separateAxes
          ? evalCurve3(noise.strength, 1, t, rnd[s + Salt.NoiseStrengthY])
          : evalCurve3(noise.strength, 1, t, rnd[s + Salt.NoiseStrength]);
        const str2 = noise.separateAxes
          ? evalCurve3(noise.strength, 2, t, rnd[s + Salt.NoiseStrengthZ])
          : evalCurve3(noise.strength, 2, t, rnd[s + Salt.NoiseStrength]);
        const damping = noise.damping && f > 0 ? 1 / f : 1;
        const amount = evalCurve(noise.positionAmount, t, rnd[s + Salt.NoiseStrength]) * damping;
        mx += n0 * str0 * amount;
        my += n1 * str1 * amount;
        mz += n2 * str2 * amount;
        const spin = evalCurve(noise.rotationAmount, t, rnd[s + Salt.NoiseStrength]);
        if (spin !== 0) rot[p + 2] += n0 * str0 * spin * dt;
      }

      pos[p] += mx * dt;
      pos[p + 1] += my * dt;
      pos[p + 2] += mz * dt;
      mot[p] = mx;
      mot[p + 1] = my;
      mot[p + 2] = mz;

      if (rotOL || hasKeyedRotOL) {
        const k = this.flip[w] * dt;
        const kr = psKeys.rotationOverLifetime;
        if (rotOL?.separate) {
          rot[p] +=
            evalKeyedCurve(rotOL.x, t, rnd[s + Salt.RotationOverLifetime], kr[0], Number.NaN) * k;
          rot[p + 1] +=
            evalKeyedCurve(rotOL.y, t, rnd[s + Salt.RotationOverLifetimeY], kr[1], Number.NaN) * k;
          rot[p + 2] +=
            evalKeyedCurve(rotOL.z, t, rnd[s + Salt.RotationOverLifetimeZ], kr[2], Number.NaN) * k;
        } else if (rotOL) {
          const scalar = !Number.isNaN(kr[2]) ? kr[2] : kr[0];
          rot[p + 2] +=
            evalKeyedCurve(rotOL.x, t, rnd[s + Salt.RotationOverLifetime], scalar, Number.NaN) * k;
        } else {
          if (!Number.isNaN(kr[2])) rot[p + 2] += kr[2] * k;
          else if (!Number.isNaN(kr[0])) rot[p + 2] += kr[0] * k;
        }
      }
      if (rotBS) {
        const [lo, hi] = rotBS.range;
        const speed = Math.hypot(mx, my, mz);
        const u = hi > lo ? Math.min(Math.max((speed - lo) / (hi - lo), 0), 1) : 0;
        const k = this.flip[w] * dt;
        if (rotBS.curve.separate) {
          rot[p] += evalCurve3(rotBS.curve, 0, u, rnd[s + Salt.RotationBySpeed]) * k;
          rot[p + 1] += evalCurve3(rotBS.curve, 1, u, rnd[s + Salt.RotationBySpeedY]) * k;
          rot[p + 2] += evalCurve3(rotBS.curve, 2, u, rnd[s + Salt.RotationBySpeedZ]) * k;
        } else {
          rot[p + 2] += evalCurve3(rotBS.curve, 2, u, rnd[s + Salt.RotationBySpeed]) * k;
        }
      }
      w++;
    }
    this.count = w;
  }

  // Lays each trailed particle's position in emitter-local space (!def.worldSpace) or world
  // space (def.worldSpace), converting regardless of whether the system itself is local or world.
  private layTrails(paths: TrailPaths, def: VfxTrails): void {
    const step = ++this.steps;
    const toWorld = this.inLocalFrame && def.worldSpace;
    const toLocal = !this.inLocalFrame && !def.worldSpace;
    if (toLocal) mat4.invert(inverseCurrent, this.current);
    const liveScale = def.sizeAffectsLifetime
      ? this.resolveScale(this.current, undefined, scaleOut)
      : scaleOut;
    for (let i = 0; i < this.count; i++) {
      const r = this.randoms[i * PARTICLE_RANDOMS + Salt.Trail];
      if (r >= def.ratio) continue;
      const path = paths.of(this.ids[i], r);
      path.seen = step;
      const p = i * 3;
      vec3.set(tmp, this.position[p], this.position[p + 1], this.position[p + 2]);
      if (toWorld) vec3.transformMat4(tmp, tmp, this.current);
      else if (toLocal) vec3.transformMat4(tmp, tmp, inverseCurrent);
      const life = this.lifetime[i];
      const tAge = life > 0 ? this.age[i] / life : 0;
      let span = evalCurve(def.lifetime, tAge, r) * life;
      if (def.sizeAffectsLifetime) {
        span *= Math.abs(this.particleAxisSize(i, 0, tAge, liveScale[0]));
      }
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
    if (this.inLocalFrame) vec3.transformMat4(tmp, tmp, this.current);
    this.deaths.push(tmp[0], tmp[1], tmp[2]);
  }

  private toSimulationSpace(v: vec3, space: 'local' | 'world'): void {
    if (space === 'world') {
      if (this.inLocalFrame) vec3.transformQuat(v, v, rotationInverse);
    } else if (this.custom) {
      vec3.transformQuat(v, v, rotationEmitter);
      vec3.transformQuat(v, v, rotationInverse);
    } else if (!this.local) {
      vec3.transformQuat(v, v, rotationEmitter);
    }
  }

  private fromSimulationSpace(v: vec3, space: 'local' | 'world'): void {
    if (space === 'world') {
      if (this.inLocalFrame) vec3.transformQuat(v, v, rotationCurrent);
    } else if (this.custom) {
      vec3.transformQuat(v, v, rotationCurrent);
      vec3.transformQuat(v, v, rotationEmitterInv);
    } else if (!this.local) {
      vec3.transformQuat(v, v, rotationEmitterInv);
    }
  }

  private resolveScale(m: mat4, localScale: [number, number, number] | undefined, out: vec3): vec3 {
    if (this.def.scalingMode === 'hierarchy') return signedScale3(m, out);
    if (this.def.scalingMode === 'local') {
      const s = localScale ?? this.nodeScaleLocal;
      return vec3.set(out, s[0], s[1], s[2]);
    }
    return vec3.set(out, 1, 1, 1);
  }

  private particleAxisSize(i: number, axis: number, t: number, fallbackScale: number): number {
    const p = i * 3;
    const s = i * PARTICLE_RANDOMS;
    const sol = this.def.sizeOverLifetime;
    const rSol = sol?.separate
      ? this.randoms[s + SOL_SALTS[axis]]
      : this.randoms[s + Salt.SizeOverLifetime];
    const over = sol ? evalCurve3(sol, axis, t, rSol) : 1;
    const sbs = this.def.sizeBySpeed;
    let bySpeed = 1;
    if (sbs) {
      const speed = Math.hypot(this.motion[p], this.motion[p + 1], this.motion[p + 2]);
      const rSbs = sbs.curve.separate
        ? this.randoms[s + SBS_SALTS[axis]]
        : this.randoms[s + Salt.SizeBySpeed];
      bySpeed = evalCurve3(sbs.curve, axis, speedFraction(speed, sbs.range), rSbs);
    }
    const sc =
      !this.inLocalFrame && this.def.scalingMode === 'hierarchy'
        ? this.birthScale[p + axis]
        : fallbackScale;
    return this.startSize[p + axis] * over * bySpeed * sc;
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
      this.birthScale[t3 + k] = this.birthScale[f3 + k];
    }
    const f4 = from * 4;
    const t4 = to * 4;
    for (let k = 0; k < 4; k++) this.startColor[t4 + k] = this.startColor[f4 + k];
    this.age[to] = this.age[from];
    this.ids[to] = this.ids[from];
    this.lifetime[to] = this.lifetime[from];
    this.flip[to] = this.flip[from];
    this.meshIndex[to] = this.meshIndex[from];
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
    stepDt = this.stepDt,
  ): void {
    const def = this.def;
    const duration = def.duration;
    const stepLength = e1 - e0;
    const start = Math.max(e0, 0);
    const end = def.looping ? e1 : Math.min(e1, duration);
    if (end <= start || duration <= 0 || stepLength <= 0) return;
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
        this.spawn((at - e0) / stepLength, at, input, k - 1, n, sub, stepDt);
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
        this.spawn((at - e0) / stepLength, at, input, k - 1, n, sub, stepDt);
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
      for (let burstIdx = 0; burstIdx < bursts.length; burstIdx++) {
        const burst = bursts[burstIdx];
        const cycles = burst.cycles > 0 ? burst.cycles : Infinity;
        const interval = burst.interval > 0 ? burst.interval : 0;
        let c = interval > 0 ? Math.max(0, Math.ceil((a - burst.time) / interval - 1e-9)) : 0;
        for (; c < cycles; c++) {
          const at = burst.time + c * interval;
          if (at >= b || at >= duration) break;
          if (at >= a) {
            this.fireBurst(burst, burstIdx, at + offset, e0, stepLength, input, sub, stepDt);
          }
          // Without an interval every cycle fires at once; an endless one fires once
          if (interval === 0 && cycles === Infinity) break;
        }
      }
    }
  }

  private fireBurst(
    burst: VfxParticleSystem['emission']['bursts'][number],
    burstIndex: number,
    at: number,
    e0: number,
    stepLength: number,
    input: ParticleStepInput,
    sub: boolean,
    stepDt: number,
  ): void {
    if (burst.probability < 1 && this.random.next() >= burst.probability) return;
    const keyedCount = this.psKeys.burstCount.get(burstIndex) ?? Number.NaN;
    const count = Math.round(
      evalKeyedCurve(
        burst.count,
        this.normalizedTime(at),
        this.random.next(),
        keyedCount,
        Number.NaN,
      ),
    );
    for (let k = 0; k < count; k++) {
      this.spawn((at - e0) / stepLength, at, input, k, count, sub, stepDt);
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
    this.birthScale = grow3(this.birthScale);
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
    const meshIndex = new Uint16Array(capacity);
    meshIndex.set(this.meshIndex);
    this.meshIndex = meshIndex;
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
    stepDt = this.stepDt,
  ) {
    if (this.count >= this.capacity && !this.grow()) {
      const ringMode = this.def.ringBufferMode ?? 'disabled';
      if (ringMode === 'pauseUntilReplaced' || ringMode === 'loopUntilReplaced') {
        // Evict the oldest live particle (index 0) while preserving birth order for trails & sortMode.
        for (let k = 1; k < this.count; k++) this.move(k, k - 1);
        this.count--;
      } else {
        // The values are drawn whether or not there is room, so a full pool does not shift
        // the stream of the particles that follow
        for (let k = 0; k < PARTICLE_RANDOMS; k++) this.random.next();
        return;
      }
    }
    const def = this.def;
    const i = this.count++;
    const p = i * 3;
    this.ids[i] = this.nextId++;
    const tn = this.normalizedTime(at);
    const remaining = Math.max(0, 1 - u) * stepDt;

    const rnd = this.randoms;
    const s = i * PARTICLE_RANDOMS;
    for (let k = 0; k < PARTICLE_RANDOMS; k++) rnd[s + k] = this.random.next();
    let life = evalCurve(def.startLifetime, tn, rnd[s + Salt.Lifetime]);
    if (def.lifetimeByEmitterSpeed) {
      const uSpeed = speedFraction(this.emitterSpeedWorld, def.lifetimeByEmitterSpeed.range);
      life *= evalCurve(
        def.lifetimeByEmitterSpeed.curve,
        uSpeed,
        rnd[s + Salt.LifetimeByEmitterSpeed],
      );
    }
    this.lifetime[i] = life > 0 ? life : 1e-6;
    this.age[i] = Math.min(remaining, this.lifetime[i] * 0.999999);

    const speed = evalCurve(def.startSpeed, tn, rnd[s + Salt.Speed]);
    // A sub-emitter's emission is timed by its parent particle's age
    const from = sub ? 0 : this.shapePhaseAt;
    if (
      !sampleShape(
        this.shape,
        rnd,
        s,
        index,
        count,
        (sub ? 0 : this.arcPhase) + this.arcSpeed(tn) * (at - from),
        (sub ? 0 : this.radiusPhase) + this.radiusSpeed(tn) * (at - from),
        shapeOut,
        this.psKeys.shapeRadius,
        this.psKeys.shapeScale,
      )
    ) {
      this.count--;
      this.nextId--;
      return;
    }

    if (this.meshCdf) {
      const mRand = rnd[s + Salt.Random];
      let picked = this.meshCdf.length - 1;
      for (let mIdx = 0; mIdx < this.meshCdf.length; mIdx++) {
        if (mRand <= this.meshCdf[mIdx]) {
          picked = mIdx;
          break;
        }
      }
      this.meshIndex[i] = picked;
    } else {
      this.meshIndex[i] = 0;
    }

    const rSizeX = rnd[s + Salt.Size];
    const rSizeY = def.startSize.separate ? rnd[s + Salt.SizeY] : rSizeX;
    const rSizeZ = def.startSize.separate ? rnd[s + Salt.SizeZ] : rSizeX;
    this.startSize[p] = evalCurve3(def.startSize, 0, tn, rSizeX);
    this.startSize[p + 1] = evalCurve3(def.startSize, 1, tn, rSizeY);
    this.startSize[p + 2] = evalCurve3(def.startSize, 2, tn, rSizeZ);

    const flip = rnd[s + Salt.RotationFlip] < def.randomizeRotationDirection ? -1 : 1;
    this.flip[i] = flip;
    if (def.startRotation.separate) {
      this.rotation[p] = evalCurve3(def.startRotation, 0, tn, rnd[s + Salt.Rotation]) * flip;
      this.rotation[p + 1] = evalCurve3(def.startRotation, 1, tn, rnd[s + Salt.RotationY]) * flip;
      this.rotation[p + 2] = evalCurve3(def.startRotation, 2, tn, rnd[s + Salt.RotationZ]) * flip;
    } else {
      this.rotation[p] = 0;
      this.rotation[p + 1] = 0;
      this.rotation[p + 2] = evalCurve(def.startRotation.x, tn, rnd[s + Salt.Rotation]) * flip;
    }
    evalGradient(def.startColor, tn, rnd[s + Salt.Color], this.startColor, i * 4);
    if (!Number.isNaN(this.psKeys.startColorAlpha)) {
      if (def.startColor.kind === 'color' || def.startColor.kind === 'randomColor') {
        this.startColor[i * 4 + 3] = this.psKeys.startColorAlpha;
      } else {
        this.startColor[i * 4 + 3] *= this.psKeys.startColorAlpha;
      }
    }
    for (let k = 0; k < 4; k++) this.startColor[i * 4 + k] *= shapeOut[6 + k];
    if (sub && subParent) this.inheritParent(i, subParent.particle, subParent.inherit);

    vec3.set(tmp, shapeOut[0], shapeOut[1], shapeOut[2]);
    vec3.set(tmp2, shapeOut[3] * speed, shapeOut[4] * speed, shapeOut[5] * speed);
    if (!this.inLocalFrame || sub) {
      lerpMatrix(birthMatrix, input.previous, input.current, u);
      vec3.transformMat4(tmp, tmp, birthMatrix);
      if (!this.inLocalFrame && def.scalingMode === 'hierarchy') {
        signedScale3(birthMatrix, scaleOut);
        this.birthScale[p] = scaleOut[0];
        this.birthScale[p + 1] = scaleOut[1];
        this.birthScale[p + 2] = scaleOut[2];
      } else {
        this.birthScale[p] = 1;
        this.birthScale[p + 1] = 1;
        this.birthScale[p + 2] = 1;
      }
    } else if (this.custom) {
      lerpMatrix(emitterBirthMatrix, input.previous, input.current, u);
      lerpMatrix(
        spaceBirthMatrix,
        input.spacePrevious ?? input.previous,
        input.spaceCurrent ?? input.current,
        u,
      );
      mat4.invert(invSpaceBirthMatrix, spaceBirthMatrix);
      mat4.multiply(birthMatrix, invSpaceBirthMatrix, emitterBirthMatrix);
      vec3.transformMat4(tmp, tmp, birthMatrix);
      this.birthScale[p] = 1;
      this.birthScale[p + 1] = 1;
      this.birthScale[p + 2] = 1;
    } else {
      this.birthScale[p] = 1;
      this.birthScale[p + 1] = 1;
      this.birthScale[p + 2] = 1;
    }
    if (!this.local) {
      vec3.transformQuat(tmp2, tmp2, rotationEmitter);
      const inherit = def.inheritVelocity;
      if (inherit?.mode === 'initial') {
        const k = evalCurve(inherit.curve, 0, rnd[s + Salt.InheritVelocity]);
        vec3.scaleAndAdd(tmp2, tmp2, emitterVelocity, k);
      }
      if (this.custom) vec3.transformQuat(tmp2, tmp2, rotationInverse);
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
      this.writeTrails(0, input.matrix, input.remainder * this.def.simulationSpeed);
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
      if (this.inLocalFrame) vec3.transformMat4(tmp, tmp, m);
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
      const fwd = input.cameraForward;
      if (fwd) {
        // Unity ParticleSystemSortMode.Depth sorts by view-Z projection dot(pos - camPos, camForward)
        // rather than radial Euclidean distance so particles keep consistent order across the FOV.
        for (let i = 0; i < n; i++) {
          const p = i * 3;
          this.sortKey[i] =
            (world[p] - c[0]) * fwd[0] +
            (world[p + 1] - c[1]) * fwd[1] +
            (world[p + 2] - c[2]) * fwd[2];
        }
      } else {
        for (let i = 0; i < n; i++) {
          const p = i * 3;
          this.sortKey[i] = vec3.squaredDistance(
            vec3.set(tmp, world[p], world[p + 1], world[p + 2]),
            c,
          );
        }
      }
      order.subarray(0, n).sort(this.byDistance);
    }

    const liveScale = this.resolveScale(m, input.localScale, writeScale);
    // Hierarchy scale already includes the host through the world matrix.
    if (def.scalingMode !== 'hierarchy') vec3.scale(liveScale, liveScale, input.unit ?? 1);
    const sol = def.sizeOverLifetime;
    const sbs = def.sizeBySpeed;
    const col = def.colorOverLifetime;
    const cbs = def.colorBySpeed;
    const sheet = def.textureSheet;
    const custom1 = def.customData?.custom1;
    const custom2 = def.customData?.custom2;
    const noise = def.noise;
    const out = this.instances;
    const rnd = this.randoms;
    mat3.fromMat4(linear, m);
    const F = PARTICLE_INSTANCE_FLOATS;
    const I = PARTICLE_INSTANCE;
    const unrollView =
      def.renderer.allowRoll === false &&
      def.renderer.mode === 'billboard' &&
      input.cameraRight &&
      input.cameraUp;
    let viewRollDelta = 0;
    if (unrollView && def.renderer.alignment === 'view' && input.cameraForward) {
      vec3.negate(facingToward, input.cameraForward);
      viewRollDelta = computeBillboardUnrollDelta(
        facingToward,
        input.cameraRight!,
        input.cameraUp!,
      );
    }

    const ringMode = def.ringBufferMode ?? 'disabled';
    const [ringLo, ringHi] = def.ringBufferLoopRange ?? [0, 1];
    const loopStartFrac = Math.max(0, Math.min(1, ringLo));
    const loopEndFrac = Math.max(loopStartFrac, Math.min(1, ringHi));

    for (let j = 0; j < n; j++) {
      const i = order[j];
      const p = i * 3;
      const o = j * F;
      const s = i * PARTICLE_RANDOMS;
      const life = this.lifetime[i];
      let age = Math.min(this.age[i] + dt, life);
      if (ringMode === 'loopUntilReplaced') {
        const loopStart = loopStartFrac * life;
        const loopEnd = loopEndFrac * life;
        if (age >= loopEnd) {
          const span = loopEnd - loopStart;
          age = span > 1e-6 ? loopStart + ((age - loopStart) % span) : loopStart;
        }
      }
      const t = age / life;
      const speed =
        sbs || cbs ? Math.hypot(this.motion[p], this.motion[p + 1], this.motion[p + 2]) : 0;

      out[o + I.position] = world[p];
      out[o + I.position + 1] = world[p + 1];
      out[o + I.position + 2] = world[p + 2];

      let nxSize = 1;
      let nySize = 1;
      let nzSize = 1;
      if (noise && !isZeroCurve(noise.sizeAmount)) {
        const amount = evalCurve(noise.sizeAmount, t, rnd[s + Salt.NoiseStrength]);
        const str0 = evalCurve3(noise.strength, 0, t, rnd[s + Salt.NoiseStrength]);
        nxSize = Math.max(0, 1 + this.noise[p] * str0 * amount);
        if (noise.separateAxes) {
          const str1 = evalCurve3(noise.strength, 1, t, rnd[s + Salt.NoiseStrengthY]);
          const str2 = evalCurve3(noise.strength, 2, t, rnd[s + Salt.NoiseStrengthZ]);
          nySize = Math.max(0, 1 + this.noise[p + 1] * str1 * amount);
          nzSize = Math.max(0, 1 + this.noise[p + 2] * str2 * amount);
        } else {
          nySize = nxSize;
          nzSize = nxSize;
        }
      }
      const uSbs = sbs ? speedFraction(speed, sbs.range) : 0;
      for (let k = 0; k < 3; k++) {
        const rSol = sol?.separate ? rnd[s + SOL_SALTS[k]] : rnd[s + Salt.SizeOverLifetime];
        const over = sol ? evalCurve3(sol, k, t, rSol) : 1;
        const rSbs = sbs?.curve.separate ? rnd[s + SBS_SALTS[k]] : rnd[s + Salt.SizeBySpeed];
        const bySpeed = sbs ? evalCurve3(sbs.curve, k, uSbs, rSbs) : 1;
        const sc =
          !this.inLocalFrame && def.scalingMode === 'hierarchy'
            ? this.birthScale[p + k]
            : liveScale[k];
        const nMul = k === 0 ? nxSize : k === 1 ? nySize : nzSize;
        out[o + I.size + k] = this.startSize[p + k] * over * bySpeed * sc * nMul;
      }

      out[o + I.rotation] = this.rotation[p];
      out[o + I.rotation + 1] = this.rotation[p + 1];
      let rollDelta = viewRollDelta;
      if (unrollView && def.renderer.alignment === 'facing' && input.camera) {
        vec3.set(
          facingToward,
          input.camera[0] - world[p],
          input.camera[1] - world[p + 1],
          input.camera[2] - world[p + 2],
        );
        if (vec3.length(facingToward) > 1e-6) {
          vec3.normalize(facingToward, facingToward);
          vec3.cross(facingRight, input.cameraUp!, facingToward);
          if (vec3.length(facingRight) > 1e-6) {
            vec3.normalize(facingRight, facingRight);
            vec3.cross(facingUp, facingToward, facingRight);
            rollDelta = computeBillboardUnrollDelta(facingToward, facingRight, facingUp);
          }
        }
      }
      out[o + I.rotation + 2] = this.rotation[p + 2] + rollDelta;
      out[o + I.agePercent] = t;

      const c4 = i * 4;
      for (let k = 0; k < 4; k++) out[o + I.color + k] = this.startColor[c4 + k];
      if (col) {
        evalGradient(col, t, rnd[s + Salt.ColorOverLifetime], color, 0);
        for (let k = 0; k < 4; k++) out[o + I.color + k] *= color[k];
      }
      if (cbs) {
        evalGradient(
          cbs.color,
          speedFraction(speed, cbs.range),
          rnd[s + Salt.ColorBySpeed],
          speedColor,
          0,
        );
        for (let k = 0; k < 4; k++) out[o + I.color + k] *= speedColor[k];
      }

      vec3.set(tmp, this.motion[p], this.motion[p + 1], this.motion[p + 2]);
      if (this.inLocalFrame) vec3.transformMat3(tmp, tmp, linear);
      out[o + I.velocity] = tmp[0];
      out[o + I.velocity + 1] = tmp[1];
      out[o + I.velocity + 2] = tmp[2];

      out[o + I.frame] = sheet ? this.sheetFrame(sheet, t, p, rnd, s, this.meshIndex[i]) : 0;
      this.writeCustom(custom1, t, s, CUSTOM1_SALTS, out, o + I.custom1);
      this.writeCustom(custom2, t, s, CUSTOM2_SALTS, out, o + I.custom2);
      out[o + I.random] = rnd[s + Salt.Random];
    }

    if (this.instanceView.length !== n * F) this.instanceView = out.subarray(0, n * F);
    this.writeTrails(n, m, dt);
    return this.instanceView;
  }

  /**
   * Partitions the most recently written instances by `meshIndex` when `renderer.meshes.length > 1`.
   * Grows target buffers lazily so repeated frames allocate nothing.
   */
  partitionInstancesByMesh(buffers: Float32Array[], counts: Int32Array): void {
    const n = Math.floor(this.instanceView.length / PARTICLE_INSTANCE_FLOATS);
    const mCount = buffers.length;
    counts.fill(0);
    if (n === 0 || mCount === 0) return;
    const F = PARTICLE_INSTANCE_FLOATS;
    const src = this.instanceView;
    const order = this.order;
    const meshIndex = this.meshIndex;
    for (let j = 0; j < n; j++) {
      const mIdx = Math.min(meshIndex[order[j]], mCount - 1);
      const c = counts[mIdx];
      const need = (c + 1) * F;
      if (buffers[mIdx].length < need) {
        const grown = new Float32Array(
          Math.max(need, Math.max(INITIAL_CAPACITY * F, buffers[mIdx].length * 2)),
        );
        grown.set(buffers[mIdx]);
        buffers[mIdx] = grown;
      }
      const o = j * F;
      buffers[mIdx].set(src.subarray(o, o + F), c * F);
      counts[mIdx] = c + 1;
    }
  }

  // The trails of this write's `n` instances: a particle's path runs from the particle (its
  // drawn position) back through the points it laid; a ribbon runs from the youngest particle
  // (or the system's transform) to the oldest. Width and color follow the particle as drawn.
  private writeTrails(n: number, m: mat4, dt: number): void {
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
      const fromLocal = !def.worldSpace;
      const evalTime = this.time + dt;
      for (let i = 0; i < n; i++) {
        const path = paths.paths.get(this.ids[i]);
        if (!path) continue;
        const o = this.instanceOf[i] * F;
        path.size = out[o + I.size];
        path.ageFraction = out[o + I.agePercent];
        for (let k = 0; k < 4; k++) path.color[k] = out[o + I.color + k];
        writer.begin();
        writer.add(world[i * 3], world[i * 3 + 1], world[i * 3 + 2]);
        this.writePath(writer, path, fromLocal, m, evalTime);
      }
      for (const path of paths.paths.values()) {
        if (path.alive) continue;
        writer.begin();
        this.writePath(writer, path, fromLocal, m, evalTime);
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
  private writePath(
    writer: TrailWriter,
    path: TrailPath,
    fromLocal: boolean,
    m: mat4,
    evalTime: number,
  ): void {
    const p = path.points;
    for (let k = p.length - 4; k >= 0; k -= 4) {
      vec3.set(tmp, p[k], p[k + 1], p[k + 2]);
      if (fromLocal) vec3.transformMat4(tmp, tmp, m);
      writer.add(tmp[0], tmp[1], tmp[2]);
    }
    if (!this.def.trails!.dieWithParticles && path.hasTail && p.length >= 4) {
      // Interpolate retiring tail vertex toward the oldest kept point to prevent abrupt snapping
      const t = path.tail;
      const span = p[3] - t[3];
      const f = span > 0 ? Math.min(Math.max((evalTime - t[3]) / span, 0), 1) : 1;
      vec3.set(tmp, t[0] + (p[0] - t[0]) * f, t[1] + (p[1] - t[1]) * f, t[2] + (p[2] - t[2]) * f);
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
    p: number,
    rnd: Float32Array,
    s: number,
    meshIdx: number,
  ) {
    const tilesX = Math.max(1, sheet.tilesX);
    const tilesY = Math.max(1, sheet.tilesY);
    const frames = sheet.mode === 'singleRow' ? tilesX : tilesX * tilesY;
    let timeT = t;
    if (sheet.timeMode === 'speed') {
      const [lo, hi] = sheet.speedRange ?? [0, 1];
      const speed = Math.hypot(this.motion[p], this.motion[p + 1], this.motion[p + 2]);
      timeT = hi > lo ? Math.min(Math.max((speed - lo) / (hi - lo), 0), 1) : 0;
    }
    const phase = timeT * Math.max(sheet.cycles, 0);
    const cyclePhase = phase >= 1 && phase === Math.floor(phase) ? 1 : phase - Math.floor(phase);
    // Clamp normalized sheet delta below `frames` so frame 1.0 at end of cycle doesn't wrap to 0
    const delta = Math.min(
      evalCurve(sheet.frameOverTime, cyclePhase, rnd[s + Salt.SheetFrame]) * frames,
      frames - 1e-4,
    );
    let frame = delta + evalCurve(sheet.startFrame, 0, rnd[s + Salt.SheetStartFrame]);
    frame = frame - Math.floor(frame / frames) * frames;
    if (frame > frames - 1e-4) frame = frames - 1e-4;
    if (sheet.mode === 'singleRow') {
      let row: number;
      if (sheet.rowMode === 'random') {
        row = Math.min(Math.floor(rnd[s + Salt.SheetRow] * tilesY), tilesY - 1);
      } else if (sheet.rowMode === 'meshIndex') {
        row = Math.min(Math.max(meshIdx, 0), tilesY - 1);
      } else {
        row = Math.min(Math.max(sheet.row, 0), tilesY - 1);
      }
      frame += row * tilesX;
    }
    return frame;
  }

  private writeCustom(
    custom: NonNullable<VfxParticleSystem['customData']>['custom1'],
    t: number,
    s: number,
    salts: readonly [number, number, number, number],
    out: Float32Array,
    o: number,
  ): void {
    if (!custom) {
      out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      return;
    }
    if (custom.mode === 'color') {
      evalGradient(custom.color, t, this.randoms[s + salts[0]], out, o);
      return;
    }
    for (let k = 0; k < 4; k++) {
      const c = custom.components[k];
      out[o + k] = c ? evalCurve(c, t, this.randoms[s + salts[k]]) : 0;
    }
  }
}
