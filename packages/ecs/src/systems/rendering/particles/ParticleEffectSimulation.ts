import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';
import type { VfxEffect, VfxWindMotor } from '@renderer/assets/vfx/types';
import {
  type LightData,
  LightType,
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
  type ParticleBatch,
  type RenderMaterialOverride,
  type SceneColorAdjustment,
  type SceneScreenEffects,
  TRAIL_SEGMENT,
} from '@renderer/frame/types';
import { mat3, mat4, vec3 } from 'gl-matrix';
import { effectNodeToRoot } from './effectNodes';
import {
  EffectPose,
  type LightState,
  restLight,
  restScreenEffect,
  type SceneDarkState,
  type ScreenEffectState,
} from './effectPose';
import {
  createParentParticle,
  type EmitterState,
  lerpMatrix,
  type ParentParticle,
  ParticleSystemSimulation,
  type ParticleStepInput,
  type SubEmitterInherit,
} from './ParticleSystemSimulation';
import { systemSeed } from './random';
import { TrailRendererSimulation } from './trailRenderer';

/** The fixed simulation step, in effect seconds. */
export const PARTICLE_STEP = 1 / 60;
/**
 * Steps simulated per frame at most. A jump further than this (a scrub across a long clip)
 * catches up over the following frames instead of stalling one.
 */
export const PARTICLE_MAX_STEPS_PER_FRAME = 600;

/** What the simulation could not take on, counted per effect for the conversion report. */
export interface ParticleEffectSkipped {
  inactiveSystems: number; // on an inactive node
  unresolvedRenderers: number; // material (or particle mesh) missing: simulated, not drawn
  subEmitters: number; // collision / trigger / manual conditions, or a target not simulated
  meshShapesWithoutData: number; // emitted from the shape origin
}

interface SimulatedSystem {
  index: number;
  node: number;
  simulation: ParticleSystemSimulation;
  // The system's node relative to the effect root at the start and the end of the current
  // step; one matrix, the rest pose, when no clip animates the effect
  nodeStart: mat4;
  nodeEnd: mat4;
  // Its node chain is active at the end of the current step. A GameObject switched off stops
  // its system and clears its particles; switched on, the system plays from its start
  // (playOnAwake), as Unity's ParticleSystem does on OnDisable / OnEnable
  active: boolean;
  // It simulates: the effect's spawn plays every system active then; one switched off stops,
  // and switched on again plays only when it plays on awake (VfxParticleSystem.playOnAwake)
  playing: boolean;
  // A clip keys its emission rates (VfxNodeTrack.emission)
  keysEmission: boolean;
  // One per drawn submesh of a mesh-mode renderer (each with its own material), else one
  batches: ParticleBatch[];
  // The system's trails (VfxParticleSystem.trails), drawn with the renderer's trail material
  trailBatch: ParticleBatch | null;
}

// A VfxTrailRenderer and the batch it draws
interface SimulatedTrail {
  node: number;
  simulation: TrailRendererSimulation;
  batch: ParticleBatch;
  // The node relative to the effect root at rest (no clip animates the effect)
  nodeMatrix: mat4;
  restActive: boolean;
  // A clip keys its fields (VfxNodeTrack.trail)
  keysTrail: boolean;
}

// A parent system's sub-emitter: its child system emits from the parent's particles
interface SubEmitterLink {
  parent: ParticleSystemSimulation;
  child: ParticleSystemSimulation;
  type: 'birth' | 'death';
  probability: number;
  // Birth: the emitter riding each live parent particle, by particle id; `step` marks the
  // last step it was seen, so the emitters of dead particles are dropped
  riders: Map<number, EmitterState & { emits: boolean; step: number }>;
  // Birth: what the children take from the parent particle they ride, when anything
  inheritance: { particle: ParentParticle; inherit: SubEmitterInherit } | null;
}

/**
 * Where an effect's root was at any effect time, evaluated rather than remembered: the same
 * time gives the same pose whether the simulation reached it frame by frame or in one jump.
 */
export interface EmitterPoses {
  /** The root's world matrix at effect time `time`, into `out`. */
  rootAt(time: number, out: mat4): void;
}

/**
 * Effect time at which a non-looping effect ends and is recycled: its delay, its duration and its
 * fade out; Infinity for a looping effect or one without a controller.
 */
export function effectEnd(effect: VfxEffect): number {
  const logic = effect.logic;
  return logic && !logic.loop
    ? Math.max(0, logic.delay) + logic.duration + logic.fadeOut
    : Infinity;
}

/**
 * One effect instance's simulation: its systems, the clock they share and the emitter pose
 * they move with.
 *
 * The effect's controller (VfxEffect.logic) frames the systems' time for the whole effect instance:
 * the systems start `delay` effect seconds in, and an effect that does not loop ends `duration`
 * (+ fadeOut) seconds after that, whatever its particles are still doing — it draws nothing from
 * then on, and its spawner may remove it. An auto-fading effect (`logic.autoFade`) fades its alpha
 * in over `fadeIn` from its start, and once its duration is up stops emitting and fades out over
 * `fadeOut` before it ends. The authored fade is a per-renderer dither alpha (1 - alpha); the
 * particles' own alpha stands in for it here.
 *
 * Every system advances in fixed steps of PARTICLE_STEP seconds, so the state at a time
 * is the same whatever frame rate reached it. Going back in time resets and re-simulates from
 * zero. With an EmitterPoses source (an effect carried by an animated host) every step takes
 * the emitter's pose at its own time, so world-space particles emitted before a jump, a seek
 * or a late load stand where the emitter was when they were born. Without one (a free effect)
 * the steps a frame covers move the emitter from the previous frame's root to this one's.
 *
 * The effect's own Animator clips (VfxEffect.animations) move its nodes on the effect's time
 * (EffectPose): every step places a system at its node's pose of the step's time, and a frame
 * draws it at the frame's, hidden while its node chain is inactive. A clip sequence's end clip
 * takes over when the effect stops: its spawner stops it, or a non-looping effect's duration is
 * up.
 *
 * Sub-emitters (VfxParticleSystem.subEmitters) are dispatched after every step: a birth
 * sub-emitter rides each parent particle and runs the child's emission on the particle's age,
 * a death sub-emitter fires the child's first burst where a parent particle died. The child
 * emits nothing on its own. A birth sub-emitter's children inherit the parent particle's
 * rotation, size, color and remaining life as its flags say (ParentParticle); a death
 * sub-emitter inherits nothing, and no exported one sets a flag.
 *
 * A system with trails (VfxParticleSystem.trails) and a trail material draws a second batch,
 * mode 'trail', of the segments ParticleSystemSimulation wrote with its instances.
 *
 * A trail renderer (VfxEffect.trailRenderers) lays its node's world position every step
 * (TrailRendererSimulation) and draws a 'trail' batch through them, its head at the node's
 * position this frame. Once the effect has stopped, its trails hold it only for its
 * `logic.fadeOut`.
 */
export class ParticleEffectSimulation {
  readonly effect: VfxEffect;
  readonly systems: SimulatedSystem[] = [];
  readonly trails: SimulatedTrail[] = [];
  readonly skipped: ParticleEffectSkipped;
  // Drawable systems' batches, in system order
  readonly batches: ParticleBatch[] = [];
  // The effect's nodes posed by its clips; undefined when nothing animates them
  readonly pose: EffectPose | undefined;
  private readonly links: SubEmitterLink[] = [];

  steps = 0; // whole steps simulated since the systems started (at `delay`)
  private remainder = 0;
  // Effect time the systems start at, and the effect's end (Infinity for a looping one)
  readonly delay: number;
  readonly end: number;
  // The effect time a non-looping effect's duration is up (Infinity for a looping one)
  private readonly durationEnd: number;
  // The effect time the effect stops, as of the last advance (EffectPose's sequence cue)
  private stop = Infinity;
  // How long the effect outlives its stop
  private readonly outlives: number;
  // Auto fade: the effect time its fade-out starts (and emission stops), and the fade lengths
  private readonly fadeStart: number;
  private readonly fadeIn: number;
  private readonly fadeOut: number;
  // The effect time the last advance reached
  private effectTime = 0;

  private readonly rootStart = mat4.create();
  private readonly rootEnd = mat4.create();
  private readonly frameRoot = mat4.create();
  private readonly interpolateFrom = mat4.create();
  // The root pose of the previous frame (the interpolation origin without a pose source)
  private lastRoot: mat4 | undefined;
  private readonly stepInput: ParticleStepInput = {
    previous: mat4.create(),
    current: mat4.create(),
    emitting: true,
  };
  private readonly systemMatrix = mat4.create();
  private readonly frameNode = mat4.create();
  private readonly sceneDark: SceneDarkState = { dark: 1, color: vec3.create(), saturation: null };
  private readonly screenEffect: ScreenEffectState = {
    intensity: 0,
    power: 1,
    smoothness: 0,
    color: vec3.create(),
  };
  private readonly light: LightState = {
    color: vec3.create(),
    intensity: 0,
    range: 0,
    spotAngle: 0,
    innerSpotAngle: 0,
    params: [0, 0, 0, 0],
    falloffExponent: 0,
  };
  private readonly lightRotation = mat3.create();

  /**
   * `batchKeyPrefix` names this effect instance in its batches' keys; `entityId` is the effect
   * entity's numeric id (negative for none), whose removal releases the batches' GPU resources.
   */
  constructor(
    effect: VfxEffect,
    resources: ParticleEffectResources,
    batchKeyPrefix: string,
    private readonly entityId: number,
  ) {
    this.effect = effect;
    const logic = effect.logic;
    this.delay = Math.max(0, logic?.delay ?? 0);
    this.end = effectEnd(effect);
    this.durationEnd = logic && !logic.loop ? this.delay + logic.duration : Infinity;
    this.outlives = logic?.fadeOut ?? 0;
    const autoFade = logic?.autoFade;
    this.fadeStart = autoFade ? this.durationEnd : Infinity;
    this.fadeIn = autoFade?.fadeIn ?? 0;
    this.fadeOut = autoFade?.fadeOut ?? 0;
    this.skipped = {
      inactiveSystems: 0,
      unresolvedRenderers: 0,
      subEmitters: 0,
      meshShapesWithoutData: 0,
    };
    this.pose = EffectPose.animates(effect) ? new EffectPose(effect) : undefined;
    const subEmitterTargets = new Set(
      effect.systems.flatMap((def) => (def.subEmitters ?? []).map((sub) => sub.system)),
    );
    effect.systems.forEach((def, index) => {
      const nodeMatrix = mat4.create();
      const { active } = effectNodeToRoot(effect, def.node, nodeMatrix);
      if (!(this.pose ? this.pose.canBeActive(def.node) : active)) {
        this.skipped.inactiveSystems++;
        return;
      }
      const shapeMesh = def.shape?.mesh ? resources.shapeMeshes?.[def.shape.mesh] : undefined;
      if (def.shape?.type === 'mesh' && !shapeMesh) this.skipped.meshShapesWithoutData++;
      const node = effect.nodes[def.node];
      const simulation = new ParticleSystemSimulation(
        def,
        systemSeed(def.seed, index),
        node ? node.scale : [1, 1, 1],
        shapeMesh,
      );
      simulation.subEmitter = subEmitterTargets.has(index);
      const batches = this.createBatches(def, index, resources, batchKeyPrefix);
      this.batches.push(...batches);
      const trailBatch = this.createTrailBatch(def, index, resources, batchKeyPrefix);
      if (trailBatch) this.batches.push(trailBatch);
      this.systems.push({
        index,
        node: def.node,
        simulation,
        nodeStart: this.pose ? mat4.clone(nodeMatrix) : nodeMatrix,
        nodeEnd: nodeMatrix,
        active: true,
        playing: true,
        keysEmission: this.pose?.drivesEmission(def.node) ?? false,
        batches,
        trailBatch,
      });
    });
    this.linkSubEmitters();
    for (const def of effect.trailRenderers ?? []) {
      const nodeMatrix = mat4.create();
      const { active } = effectNodeToRoot(effect, def.node, nodeMatrix);
      if (!(this.pose ? this.pose.canBeActive(def.node) : active)) continue;
      const material = def.material ? resources.materials[def.material] : undefined;
      if (!material) {
        this.skipped.unresolvedRenderers++;
        continue;
      }
      const batch = ribbonBatch(
        `${batchKeyPrefix}:trailRenderer:${this.trails.length}`,
        this.entityId,
        material,
        def.blade ? 'local' : 'view',
        def.sortingOrder,
        0,
      );
      this.batches.push(batch);
      this.trails.push({
        node: def.node,
        simulation: new TrailRendererSimulation(def),
        batch,
        nodeMatrix,
        restActive: active,
        keysTrail: this.pose?.drivesTrail(def.node) ?? false,
      });
    }
  }

  private linkSubEmitters(): void {
    const byIndex = new Map(this.systems.map((system) => [system.index, system.simulation]));
    for (const system of this.systems) {
      for (const sub of this.effect.systems[system.index].subEmitters ?? []) {
        const child = byIndex.get(sub.system);
        if (!child || (sub.type !== 'birth' && sub.type !== 'death')) {
          this.skipped.subEmitters++;
          continue;
        }
        if (sub.type === 'death') system.simulation.recordDeaths = true;
        const inherit: SubEmitterInherit = {
          rotation: sub.inherit.includes('rotation'),
          size: sub.inherit.includes('size'),
          color: sub.inherit.includes('color'),
          lifetime: sub.inherit.includes('lifetime'),
        };
        const inherits = inherit.rotation || inherit.size || inherit.color || inherit.lifetime;
        this.links.push({
          parent: system.simulation,
          child,
          type: sub.type,
          probability: sub.probability,
          riders: new Map(),
          inheritance:
            sub.type === 'birth' && inherits ? { particle: createParentParticle(), inherit } : null,
        });
      }
    }
  }

  // Runs the sub-emitters on the step just simulated
  private subEmit(): void {
    const at = vec3.create();
    for (const link of this.links) {
      const { parent, child } = link;
      if (link.type === 'death') {
        const deaths = parent.deaths;
        for (let i = 0; i < deaths.length; i += 3) {
          if (!child.chance(link.probability)) continue;
          vec3.set(at, deaths[i], deaths[i + 1], deaths[i + 2]);
          child.emitDeath(at);
        }
        continue;
      }
      const step = this.steps;
      const dt = parent.lastStepDt;
      parent.forEachParticle((id, age, previous, current, index) => {
        let rider = link.riders.get(id);
        if (!rider) {
          rider = { rate: 0, distance: 0, emits: child.chance(link.probability), step };
          link.riders.set(id, rider);
        }
        rider.step = step;
        if (!rider.emits) return;
        if (link.inheritance) parent.readParent(index, link.inheritance.particle);
        child.emitBirth(rider, age, dt, previous, current, link.inheritance);
      });
      for (const [id, rider] of link.riders) if (rider.step !== step) link.riders.delete(id);
    }
  }

  // One batch per drawn submesh of a mesh-mode renderer, each with its submesh's material and
  // all sharing the system's instances; one batch otherwise
  private createBatches(
    def: VfxEffect['systems'][number],
    index: number,
    resources: ParticleEffectResources,
    batchKeyPrefix: string,
  ): ParticleBatch[] {
    const renderer = def.renderer;
    const mode = renderer.mode;
    if (mode === 'none') return [];
    const submeshes =
      mode === 'mesh' && renderer.mesh ? resources.meshes?.[renderer.mesh] : undefined;
    const materials = [renderer.material, ...(renderer.submeshMaterials ?? [])];
    const parts = mode === 'mesh' ? (submeshes ?? []) : [undefined];
    const sheet = def.textureSheet;
    const batches = parts.flatMap((mesh, submesh): ParticleBatch[] => {
      const name = materials[submesh];
      const material = name ? resources.materials[name] : undefined;
      if (!material) return [];
      return [
        {
          batchKey: `${batchKeyPrefix}:${index}${submesh ? `:${submesh}` : ''}`,
          entityId: this.entityId,
          materialKey: material.materialKey,
          material: material.material,
          mode,
          meshGeometryId: mesh?.geometryId,
          meshGeometry: mesh?.geometry,
          alignment: renderer.alignment,
          pivot: [...renderer.pivot],
          flip: [...renderer.flip],
          lengthScale: renderer.lengthScale,
          velocityScale: renderer.velocityScale,
          screenSize:
            mode === 'billboard' ? [renderer.minParticleSize, renderer.maxParticleSize] : undefined,
          sheetTiles: sheet ? [Math.max(1, sheet.tilesX), Math.max(1, sheet.tilesY)] : [1, 1],
          vertexStreams: [...renderer.vertexStreams],
          count: 0,
          instances: new Float32Array(0),
          sortingOrder: renderer.sortingOrder,
          sortingFudge: renderer.sortingFudge,
          center: [0, 0, 0],
          worldMatrix: mat4.create(),
        },
      ];
    });
    if (batches.length === 0) this.skipped.unresolvedRenderers++;
    return batches;
  }

  // Trails draw with the renderer's second material, whatever the particles' render mode
  // (Unity's 'None' mode draws the trails alone); a trail record carries its own geometry, so
  // the quad-shaping settings stay neutral. Trails take the uv stream alone: Unity's trail mesh
  // carries position, color and uv.
  private createTrailBatch(
    def: VfxEffect['systems'][number],
    index: number,
    resources: ParticleEffectResources,
    batchKeyPrefix: string,
  ): ParticleBatch | null {
    const name = def.trails ? def.renderer.trailMaterial : null;
    if (!name) return null;
    const material = resources.materials[name];
    if (!material) {
      this.skipped.unresolvedRenderers++;
      return null;
    }
    return ribbonBatch(
      `${batchKeyPrefix}:${index}:trail`,
      this.entityId,
      material,
      'view',
      def.renderer.sortingOrder,
      def.renderer.sortingFudge,
    );
  }

  /** Effect seconds simulated so far. */
  get time(): number {
    return this.started
      ? this.delay + this.steps * PARTICLE_STEP + this.remainder
      : this.effectTime;
  }

  // The systems run: the effect is past its delay
  private get started(): boolean {
    return this.effectTime >= this.delay;
  }

  /** The effect is over: past its end, it draws nothing. */
  get ended(): boolean {
    return this.effectTime >= this.end;
  }

  /**
   * The effect is on stage: past its delay (it starts then, its renderers with it) and before its
   * end. Its particle systems and mesh renderers draw only while it is.
   */
  get onStage(): boolean {
    return this.started && !this.ended;
  }

  /** The effect's auto-fade alpha now, 0..1 (1 without an auto fade). */
  get alpha(): number {
    const t = this.effectTime;
    let alpha = 1;
    if (this.fadeIn > 0 && t < this.delay + this.fadeIn) alpha = (t - this.delay) / this.fadeIn;
    if (t >= this.fadeStart) {
      alpha = this.fadeOut > 0 ? Math.min(alpha, 1 - (t - this.fadeStart) / this.fadeOut) : 0;
    }
    return Math.min(1, Math.max(0, alpha));
  }

  // Emission stops when the spawner says so, or when the auto fade-out starts
  private stopsEmittingAt(stopEmittingAt: number | undefined): number {
    return Math.min(stopEmittingAt ?? Infinity, this.fadeStart);
  }

  // The effect stops when the spawner says so, or when a non-looping effect's duration is up
  private stopsAt(stopEmittingAt: number | undefined): number {
    return Math.min(stopEmittingAt ?? Infinity, this.durationEnd);
  }

  reset(): void {
    this.steps = 0;
    this.remainder = 0;
    for (const system of this.systems) system.simulation.reset();
    for (const trail of this.trails) trail.simulation.reset();
    for (const link of this.links) link.riders.clear();
  }

  /**
   * Brings the simulation to effect time `target` with the effect root at `root` (world) now.
   * Emission stops for steps at or after `stopEmittingAt`. `poses`, when given, places the
   * emitter at every step; `root` is then only the pose this frame draws local systems at.
   */
  advance(
    target: number,
    root: mat4,
    stopEmittingAt: number | undefined,
    poses?: EmitterPoses,
  ): void {
    this.effectTime = Math.max(0, target);
    this.stop = this.stopsAt(stopEmittingAt);
    mat4.copy(this.frameRoot, root);
    this.lastRoot ??= mat4.create();
    if (!this.started) {
      if (this.steps > 0 || this.remainder > 0) this.reset();
      mat4.copy(this.lastRoot, root);
      return;
    }
    const delay = this.delay;
    target = this.effectTime - delay;
    const goal = Math.floor(target / PARTICLE_STEP + 1e-6);
    if (goal < this.steps) this.reset();

    const fromStep = this.steps;
    const last = Math.min(goal, this.steps + PARTICLE_MAX_STEPS_PER_FRAME);
    if (this.steps < last) {
      if (poses) poses.rootAt(delay + this.steps * PARTICLE_STEP, this.rootEnd);
      else mat4.copy(this.rootEnd, this.lastRoot ?? root);
      mat4.copy(this.interpolateFrom, this.rootEnd);
      this.poseNodes(delay + this.steps * PARTICLE_STEP);
    }
    const input = this.stepInput;
    const stopAt = this.stopsEmittingAt(stopEmittingAt);
    while (this.steps < last) {
      const next = this.steps + 1;
      mat4.copy(this.rootStart, this.rootEnd);
      if (poses) {
        poses.rootAt(delay + next * PARTICLE_STEP, this.rootEnd);
      } else {
        const span = goal - fromStep;
        lerpMatrix(
          this.rootEnd,
          this.interpolateFrom,
          root,
          span > 0 ? (next - fromStep) / span : 1,
        );
      }
      this.poseNodes(delay + next * PARTICLE_STEP);
      input.emitting = delay + this.steps * PARTICLE_STEP < stopAt;
      for (const system of this.systems) {
        if (!system.active || !system.playing) continue;
        mat4.multiply(input.previous, this.rootStart, system.nodeStart);
        mat4.multiply(input.current, this.rootEnd, system.nodeEnd);
        system.simulation.step(PARTICLE_STEP, input);
      }
      this.steps = next;
      if (this.links.length) this.subEmit();
      if (this.trails.length) this.layTrails(delay + next * PARTICLE_STEP);
    }
    this.remainder = this.steps === goal ? target - goal * PARTICLE_STEP : 0;
    mat4.copy(this.lastRoot, root);
  }

  // Lays every trail renderer's position at effect time `time`, the end of the step just
  // simulated (the pose and rootEnd are there)
  private layTrails(time: number): void {
    for (const trail of this.trails) {
      const active = this.pose
        ? this.pose.nodeToRoot(trail.node, this.frameNode)
        : (mat4.copy(this.frameNode, trail.nodeMatrix), trail.restActive);
      if (trail.keysTrail) this.pose?.trailAt(trail.node, trail.simulation.keys);
      mat4.multiply(this.systemMatrix, this.rootEnd, this.frameNode);
      trail.simulation.step(time, this.systemMatrix, active);
    }
  }

  // Moves every system's node pose on to effect time `time`: the end pose becomes the start
  private poseNodes(time: number): void {
    const pose = this.pose;
    if (!pose) return;
    pose.at(time, this.stop);
    for (const system of this.systems) {
      mat4.copy(system.nodeStart, system.nodeEnd);
      const active = pose.nodeToRoot(system.node, system.nodeEnd);
      if (system.keysEmission) pose.emissionAt(system.node, system.simulation.emissionKeys);
      if (system.active && !active) {
        system.simulation.reset();
        system.playing = false;
      } else if (!system.active && active) {
        system.playing = this.effect.systems[system.index].playOnAwake;
      }
      system.active = active;
    }
  }

  /**
   * The transform from node `index` to the effect root at the time the last advance reached,
   * into `out`, and whether the node's chain is active then.
   */
  nodeToRoot(index: number, out: mat4): boolean {
    if (this.pose) {
      this.pose.at(this.effectTime, this.stop);
      return this.pose.nodeToRoot(index, out);
    }
    return effectNodeToRoot(this.effect, index, out).active;
  }

  /**
   * Whether node `index`'s renderer is enabled at the time the last advance reached: as the
   * effect's clips key it, else `rest` (the cooked renderer's `enabled`).
   */
  enabledAt(index: number, rest: boolean): boolean {
    if (!this.pose) return rest;
    this.pose.at(this.effectTime, this.stop);
    return this.pose.enabledAt(index, rest);
  }

  /**
   * The material properties the effect's clips drive on node `index`'s renderer at the time
   * the last advance reached; undefined when none do.
   */
  materialAt(index: number): RenderMaterialOverride | undefined {
    if (!this.pose) return undefined;
    this.pose.at(this.effectTime, this.stop);
    return this.pose.materialAt(index);
  }

  /**
   * Lowers `out` to the scene colour adjustment of each of the effect's VFXSceneDarks that is on
   * at the time the last advance reached: the scene takes the component-wise minimum of the
   * scales and the lowest saturation over every active one. A scale at `dark` 0.99 or more
   * scales nothing (VFXSceneDark.sceneDark); a null saturation leaves it alone.
   */
  sceneColorAdjustment(out: SceneColorAdjustment): void {
    if (!this.onStage) return;
    const state = this.sceneDark;
    for (const sceneDark of this.effect.sceneDarks ?? []) {
      let on: boolean;
      if (this.pose) {
        this.pose.at(this.effectTime, this.stop);
        on = this.pose.sceneDarkAt(sceneDark, state);
      } else {
        on =
          sceneDark.enabled && effectNodeToRoot(this.effect, sceneDark.node, this.frameNode).active;
        state.dark = sceneDark.dark;
        vec3.copy(state.color, sceneDark.color);
        state.saturation = sceneDark.saturation;
      }
      if (!on) continue;
      if (state.saturation !== null) {
        out.saturation = Math.min(out.saturation, Math.max(state.saturation, 0));
      }
      if (state.dark >= 0.99) continue;
      const dark = Math.min(Math.max(state.dark, 0), 1);
      for (let c = 0; c < 3; c++) {
        out.scale[c] = Math.min(out.scale[c], state.color[c] + (1 - state.color[c]) * dark);
      }
    }
  }

  /**
   * Wind motor `motor` at the time the last advance reached, its node's transform to the effect
   * root into `out`; none while it is off.
   */
  windAt(motor: VfxWindMotor, out: mat4): VfxWindMotor | undefined {
    if (this.pose) {
      this.pose.at(this.effectTime, this.stop);
      this.pose.nodeToRoot(motor.node, out);
      return this.pose.windAt(motor);
    }
    const { active } = effectNodeToRoot(this.effect, motor.node, out);
    return active && motor.enabled && motor.speed !== 0 ? motor : undefined;
  }

  /**
   * Raises `out` to each of the effect's VFXPP components that is on at the time the last
   * advance reached, where it is more intense than what `out` holds of its kind: a component is
   * on while it is enabled and every node on its chain active.
   */
  screenEffects(out: SceneScreenEffects): void {
    if (!this.onStage) return;
    const state = this.screenEffect;
    for (const effect of this.effect.screenEffects ?? []) {
      let on: boolean;
      if (this.pose) {
        this.pose.at(this.effectTime, this.stop);
        on = this.pose.screenEffectAt(effect, state);
        this.pose.nodeToRoot(effect.node, this.frameNode);
      } else {
        restScreenEffect(effect, state);
        on = effect.enabled && effectNodeToRoot(this.effect, effect.node, this.frameNode).active;
      }
      if (!on || state.intensity <= out[effect.kind].intensity) continue;
      if (effect.kind === 'vignette') {
        out.vignette = {
          intensity: state.intensity,
          color: [state.color[0], state.color[1], state.color[2]],
          smoothness: state.smoothness,
          rounded: effect.rounded,
        };
        continue;
      }
      let center: [number, number, number] | null = null;
      if (effect.centerOnNode) {
        mat4.multiply(this.systemMatrix, this.frameRoot, this.frameNode);
        center = [this.systemMatrix[12], this.systemMatrix[13], this.systemMatrix[14]];
      }
      if (effect.kind === 'radialBlur') {
        out.radialBlur = {
          intensity: state.intensity,
          power: state.power,
          averageSteps: effect.averageSteps,
          center,
        };
      } else {
        out.chromaticAberration = {
          intensity: state.intensity,
          averageSteps: effect.averageSteps,
          center,
        };
      }
    }
  }

  /**
   * Appends the effect's lights that are on at the time the last advance reached to `out`, in
   * world space, scaled by the effect's fade: a light is on while it is enabled, every node on
   * its chain active and its intensity above 0.
   */
  lights(out: LightData[]): void {
    if (!this.onStage) return;
    const state = this.light;
    const weight = this.alpha;
    if (weight <= 0) return;
    for (const light of this.effect.lights ?? []) {
      if (!light.enabled) continue;
      let active: boolean;
      if (this.pose) {
        this.pose.at(this.effectTime, this.stop);
        active = this.pose.lightAt(light, state);
        this.pose.nodeToRoot(light.node, this.frameNode);
      } else {
        restLight(light, state);
        active = effectNodeToRoot(this.effect, light.node, this.frameNode).active;
      }
      if (!active || state.intensity <= 0) continue;
      mat4.multiply(this.systemMatrix, this.frameRoot, this.frameNode);
      const base = {
        color: [state.color[0], state.color[1], state.color[2]] as [number, number, number],
        intensity: state.intensity,
        weight,
        castShadow: false,
        hgrp: {
          nprType: light.npr.type,
          nprParams: [...state.params] as [number, number, number, number],
          falloffExponent: state.falloffExponent,
          specularIntensity: light.specularIntensity,
        },
      };
      const position = mat4.getTranslation(vec3.create(), this.systemMatrix);
      if (light.type === 'point') {
        out.push({ ...base, type: LightType.POINT, position, range: state.range });
        continue;
      }
      // A spot shines along its node's +z
      const direction = vec3.fromValues(0, 0, 1);
      vec3.transformMat3(
        direction,
        direction,
        mat3.fromMat4(this.lightRotation, this.systemMatrix),
      );
      vec3.normalize(direction, direction);
      out.push({
        ...base,
        type: LightType.SPOT,
        position,
        direction,
        innerCone: state.innerSpotAngle,
        outerCone: state.spotAngle,
        range: state.range,
      });
    }
  }

  /**
   * The effect is over, or its systems are done: nothing alive, nothing more to emit. An effect
   * that darkens the scene, sets a screen effect or lights it holds that until its end, whatever
   * its systems do; one with a wind motor lasts until its clips have run, when it has an end.
   */
  finished(stopEmittingAt: number | undefined): boolean {
    if (this.ended) return true;
    if (!this.started) return false;
    const { sceneDarks, screenEffects, lights, windMotors } = this.effect;
    if (sceneDarks?.length || screenEffects?.length || lights?.length) return false;
    const emitting = this.time < this.stopsEmittingAt(stopEmittingAt);
    // A switched-off system is done once no clip can switch it on again
    const stop = this.stopsAt(stopEmittingAt);
    const settled = !this.pose || this.pose.settled(this.effectTime, stop);
    if (windMotors?.length && !settled && Number.isFinite(this.end)) return false;
    const trailsDone =
      this.effectTime >= stop + this.outlives ||
      this.trails.every((t) => t.simulation.idle(this.effectTime));
    return (
      trailsDone &&
      this.systems.every(
        (s) => (!(s.active && s.playing) && settled) || s.simulation.finished(emitting),
      )
    );
  }

  /**
   * Writes this frame's instances into the batches. `unit`: world units per unit of the frame
   * the effect is authored in, its host's scale (ParticleWriteInput.unit).
   */
  write(camera: vec3 | undefined, unit = 1): void {
    const drawn = this.onStage;
    const alpha = this.alpha;
    for (const system of this.systems) {
      const { batches, trailBatch } = system;
      if (batches.length === 0 && !trailBatch) continue;
      const shown = !this.pose || this.nodeToRoot(system.node, this.frameNode);
      // A disabled renderer hides the particles; its system simulates on
      const enabled = this.enabledAt(
        system.node,
        this.effect.systems[system.index].renderer.enabled !== false,
      );
      if (!drawn || !shown || !enabled) {
        for (const batch of batches) batch.count = 0;
        if (trailBatch) trailBatch.count = 0;
        continue;
      }
      mat4.multiply(this.systemMatrix, this.frameRoot, this.pose ? this.frameNode : system.nodeEnd);
      const simulation = system.simulation;
      const instances = simulation.write({
        matrix: this.systemMatrix,
        remainder: this.remainder,
        camera,
        unit,
      });
      // The clips' material curves on the system's renderer reach both its materials
      const override = this.materialAt(system.node);
      if (batches.length > 0) fade(instances, simulation.count, alpha, [PARTICLE_INSTANCE.color]);
      for (const batch of batches) {
        batch.override = override;
        batch.instances = instances;
        batch.count = simulation.count;
        this.place(batch, simulation);
      }
      if (trailBatch) {
        trailBatch.override = override;
        trailBatch.instances = simulation.trailInstances!;
        trailBatch.count = simulation.trailCount;
        fade(trailBatch.instances, trailBatch.count, alpha, [
          TRAIL_SEGMENT.startColor,
          TRAIL_SEGMENT.endColor,
        ]);
        this.place(trailBatch, simulation);
      }
    }
    this.writeTrails(alpha);
  }

  private writeTrails(alpha: number): void {
    for (const trail of this.trails) {
      const { batch, simulation } = trail;
      const shown = this.nodeToRoot(trail.node, this.frameNode);
      const enabled = this.enabledAt(trail.node, simulation.def.enabled !== false);
      if (!this.onStage || !shown || !enabled) {
        batch.count = 0;
        continue;
      }
      mat4.multiply(this.systemMatrix, this.frameRoot, this.frameNode);
      batch.override = this.materialAt(trail.node);
      batch.instances = simulation.write(this.effectTime, this.systemMatrix);
      batch.count = simulation.count;
      fade(batch.instances, batch.count, alpha, [TRAIL_SEGMENT.startColor, TRAIL_SEGMENT.endColor]);
      vec3.copy(batch.center as vec3, simulation.head);
    }
  }

  private place(batch: ParticleBatch, simulation: ParticleSystemSimulation): void {
    batch.center[0] = simulation.center[0];
    batch.center[1] = simulation.center[1];
    batch.center[2] = simulation.center[2];
    mat4.copy(batch.worldMatrix, this.systemMatrix);
  }
}

// Scales the alpha of each record's colors at `colors` by `alpha`
function fade(instances: Float32Array, count: number, alpha: number, colors: number[]): void {
  if (alpha >= 1) return;
  for (let i = 0; i < count; i++) {
    for (const c of colors) instances[i * PARTICLE_INSTANCE_FLOATS + c + 3] *= alpha;
  }
}

// A batch of trail segments (TRAIL_SEGMENT): a record carries its own geometry, so the
// quad-shaping settings stay neutral, and the strip carries position, color and uv alone
function ribbonBatch(
  batchKey: string,
  entityId: number,
  material: ParticleEffectResources['materials'][string],
  alignment: 'view' | 'local',
  sortingOrder: number,
  sortingFudge: number,
): ParticleBatch {
  return {
    batchKey,
    entityId,
    materialKey: material.materialKey,
    material: material.material,
    mode: 'trail',
    alignment,
    pivot: [0, 0, 0],
    flip: [0, 0, 0],
    lengthScale: 1,
    velocityScale: 0,
    sheetTiles: [1, 1],
    vertexStreams: ['position', 'color', 'uv'],
    count: 0,
    instances: new Float32Array(0),
    sortingOrder,
    sortingFudge,
    center: [0, 0, 0],
    worldMatrix: mat4.create(),
  };
}

/**
 * What an effect draws once it plays, for a render preload (WebGPURenderSystem.preload): the
 * particle batches its systems will fill, still empty, and its mesh renderers' model assets.
 */
export function effectRenderPreload(
  effect: VfxEffect,
  resources: ParticleEffectResources,
): { particles: ParticleBatch[]; models: string[] } {
  return {
    particles: new ParticleEffectSimulation(effect, resources, 'preload', -1).batches,
    models: (resources.meshRenderers ?? []).map(({ assetId }) => assetId),
  };
}
