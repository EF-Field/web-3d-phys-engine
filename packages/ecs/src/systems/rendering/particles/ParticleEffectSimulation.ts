import { eulerDegZXY } from '@animation/camera/pose';
import { Physics } from '@physics';
import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';
import type {
  VfxBackFaceHide,
  VfxBillboard,
  VfxEffect,
  VfxFollowBone,
  VfxQuadScreenFit,
  VfxScaleByFov,
  VfxSequenceFrame,
  VfxWindMotor,
} from '@renderer/assets/vfx/types';
import {
  type LightData,
  LightType,
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
  type ParticleBatch,
  type RenderMaterialOverride,
  type SceneColorAdjustment,
  type SceneScreenEffects,
  type SceneScreenMaterial,
  TRAIL_SEGMENT,
} from '@renderer/frame/types';
import { mat3, mat4, quat, vec3 } from 'gl-matrix';
import { placedWindMotor } from '../EffectWindSystem';
import type { ActiveCameraLens } from '../cameraFrame';
import { collectCulledLodNodes, effectNodeToRoot } from './effectNodes';
import {
  createScreenEffectState,
  EffectPose,
  type LightState,
  restLight,
  restScreenEffect,
  type SceneDarkState,
  type ScreenEffectState,
} from './effectPose';
import type { ActiveForceField } from './externalForces';
import { LineRendererSimulation } from './lineRenderer';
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
const EMPTY_INSTANCES = new Float32Array(0);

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
  // Custom simulation space node transforms (only allocated when `simulation.custom`)
  customStart?: mat4;
  customEnd?: mat4;
  // Its node chain is active at the end of the current step. A GameObject switched off stops
  // its system and clears its particles; switched on, the system plays from its start
  // (playOnAwake), as Unity's ParticleSystem does on OnDisable / OnEnable
  active: boolean;
  // It simulates: the effect's spawn plays every system active then; one switched off stops,
  // and switched on again plays only when it plays on awake (VfxParticleSystem.playOnAwake)
  playing: boolean;
  // A clip keys its emission rates (VfxNodeTrack.emission)
  keysEmission: boolean;
  // A clip keys its additional particleSystem curves (VfxNodeTrack.particleSystem)
  keysParticleSystem: boolean;
  // One per drawn submesh of a mesh-mode renderer (each with its own material), else one
  batches: ParticleBatch[];
  // Set when renderer.meshes.length > 1: batches grouped per mesh index for write()-time partitioning
  meshBatches?: ParticleBatch[][];
  meshPartitionBuffers?: Float32Array[];
  meshPartitionCounts?: Int32Array;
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

// A VfxLineRenderer and the batch it draws
interface SimulatedLine {
  node: number;
  simulation: LineRendererSimulation;
  batch: ParticleBatch;
  nodeMatrix: mat4;
  restActive: boolean;
  keysLine: boolean;
}

interface DeathRider extends EmitterState {
  pos: vec3;
  elapsed: number;
  parent: { particle: ParentParticle; inherit: SubEmitterInherit } | null;
}

// A parent system's sub-emitter: its child system emits from the parent's particles
interface SubEmitterLink {
  parent: ParticleSystemSimulation;
  child: ParticleSystemSimulation;
  type: 'birth' | 'death';
  probability: number;
  // Birth: the emitter riding each live parent particle, by particle id; `step` marks the
  // last step it was seen, so the emitters of dead particles are dropped
  riders: Map<number, EmitterState & { emits: boolean; step: number; lastAge: number }>;
  // Death: emitters spawned at parent death sites running full child lifecycles
  deathRiders: DeathRider[];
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
 * Checks whether an effect root at `rootPos` (world units) lies within
 * `effect.logic.distanceLodInfos` relative to `cameraPos` (world units).
 */
export function isWithinDistanceLod(
  effect: VfxEffect,
  rootPosX: number,
  rootPosY: number,
  rootPosZ: number,
  cameraPos: vec3 | undefined,
  worldUnitsPerMetre = 1,
): boolean {
  const lod = effect.logic?.distanceLodInfos;
  if (!lod || !cameraPos) return true;
  const units = worldUnitsPerMetre > 0 ? worldUnitsPerMetre : 1;
  const dist =
    Math.hypot(rootPosX - cameraPos[0], rootPosY - cameraPos[1], rootPosZ - cameraPos[2]) / units;
  if (lod.minDistance !== undefined && dist < lod.minDistance) return false;
  if (lod.maxDistance !== undefined && lod.maxDistance > 0 && dist > lod.maxDistance) return false;
  return true;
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
  readonly lines: SimulatedLine[] = [];
  readonly culledLodNodes: ReadonlySet<number>;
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
  private readonly hasAutoFade: boolean;
  private stopEmittingAtVal: number | undefined;
  // The effect time the last advance reached
  private effectTime = 0;

  private readonly rootStart = mat4.create();
  private readonly rootEnd = mat4.create();
  // Metre-space effect root (`worldFrameRoot` divided by `worldUnitsPerMetre`) so every particle
  // and trail physics equation runs in Unity's 1 unit = 1 metre space regardless of stage scale.
  private readonly frameRoot = mat4.create();
  private readonly worldFrameRoot = mat4.create();
  private readonly cameraMetre = vec3.create();
  private worldUnitsPerMetre = 1;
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
  private readonly screenEffect: ScreenEffectState = createScreenEffectState();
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
  private readonly resources: ParticleEffectResources;
  private readonly followBoneByNode = new Map<number, VfxFollowBone>();
  private readonly billboardByNode = new Map<number, VfxBillboard>();
  private readonly quadScreenFitByNode = new Map<number, VfxQuadScreenFit>();
  private readonly scaleByFovByNode = new Map<number, VfxScaleByFov>();
  private readonly sequenceFrameByNode = new Map<number, VfxSequenceFrame>();
  private readonly backFaceHideByNode = new Map<number, VfxBackFaceHide>();
  private readonly helperScratchMat2 = mat4.create();
  private readonly helperScratchPos = vec3.create();
  private readonly helperScratchScale = vec3.create();
  private readonly helperScratchRot = quat.create();
  private readonly helperScratchEuler = vec3.create();
  private readonly helperScratchQuat = quat.create();
  private readonly linearScratch = mat3.create();
  private readonly identityMat = mat4.create();
  private readonly seqFrameScratch = { displayFrame: 0, firstFrame: 0 };
  private readonly volumeKeysScratch = { blendFactor: 1, weight: 1 };
  private readonly activeForceFields: ActiveForceField[] = [];
  private readonly placedWinds: Physics.Wind.PlacedMotor[] = [];
  private readonly hasExternalForceSystems: boolean;
  private readonly cameraRightScratch = vec3.create();
  private readonly cameraUpScratch = vec3.create();
  private readonly cameraFallbackPos = vec3.create();
  private readonly customWriteScratch = mat4.create();
  private externalFollowTargets: ReadonlyMap<number, mat4> | undefined;
  private cameraWorld: mat4 | undefined;
  private cameraLens: ActiveCameraLens | undefined;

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
    this.resources = resources;
    this.culledLodNodes = collectCulledLodNodes(effect);
    for (const fb of effect.followBones ?? []) this.followBoneByNode.set(fb.node, fb);
    for (const bb of effect.billboards ?? []) this.billboardByNode.set(bb.node, bb);
    for (const qsf of effect.quadScreenFits ?? []) this.quadScreenFitByNode.set(qsf.node, qsf);
    for (const sfv of effect.scaleByFovs ?? []) this.scaleByFovByNode.set(sfv.node, sfv);
    for (const sf of effect.sequenceFrames ?? []) this.sequenceFrameByNode.set(sf.node, sf);
    for (const bf of effect.backFaceHides ?? []) this.backFaceHideByNode.set(bf.node, bf);
    const logic = effect.logic;
    this.delay = Math.max(0, logic?.delay ?? 0);
    this.end = effectEnd(effect);
    this.durationEnd = logic && !logic.loop ? this.delay + logic.duration : Infinity;
    this.outlives = logic?.fadeOut ?? 0;
    const autoFade = logic?.autoFade;
    this.hasAutoFade = Boolean(autoFade);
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
      if (this.culledLodNodes.has(def.node)) return;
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
        resources.shapeTextures,
      );
      simulation.subEmitter = subEmitterTargets.has(index);
      const { batches, meshBatches } = this.createBatches(def, index, resources, batchKeyPrefix);
      this.batches.push(...batches);
      const trailBatch = this.createTrailBatch(def, index, resources, batchKeyPrefix);
      if (trailBatch) this.batches.push(trailBatch);
      let customStart: mat4 | undefined;
      let customEnd: mat4 | undefined;
      if (simulation.custom && def.customSimulationSpaceNode !== undefined) {
        customEnd = mat4.create();
        this.rawNodeToRoot(def.customSimulationSpaceNode, customEnd);
        customStart = mat4.clone(customEnd);
      }
      this.systems.push({
        index,
        node: def.node,
        simulation,
        nodeStart: this.pose ? mat4.clone(nodeMatrix) : nodeMatrix,
        nodeEnd: nodeMatrix,
        ...(customStart && customEnd ? { customStart, customEnd } : {}),
        active: true,
        playing: true,
        keysEmission: this.pose?.drivesEmission(def.node) ?? false,
        keysParticleSystem: this.pose?.drivesParticleSystem(def.node) ?? false,
        batches,
        ...(meshBatches
          ? {
              meshBatches,
              meshPartitionBuffers: meshBatches.map(() => new Float32Array(0)),
              meshPartitionCounts: new Int32Array(meshBatches.length),
            }
          : {}),
        trailBatch,
      });
    });
    this.hasExternalForceSystems = this.systems.some(
      (s) => s.simulation.def.externalForces && s.simulation.def.externalForces.multiplier !== 0,
    );
    this.linkSubEmitters();
    for (const def of effect.trailRenderers ?? []) {
      if (this.culledLodNodes.has(def.node)) continue;
      const nodeMatrix = mat4.create();
      const { active } = effectNodeToRoot(effect, def.node, nodeMatrix);
      if (!(this.pose ? this.pose.canBeActive(def.node) : active)) continue;
      const material = def.material ? resources.materials[def.material] : undefined;
      if (!material) {
        this.skipped.unresolvedRenderers++;
        continue;
      }
      const hasStaticPoints =
        !!def.staticPoints &&
        def.staticPoints.points.length >= 2 &&
        !def.staticPoints.isErosionLine;
      const batch = ribbonBatch(
        `${batchKeyPrefix}:trailRenderer:${this.trails.length}`,
        this.entityId,
        material,
        def.blade || hasStaticPoints ? 'local' : 'view',
        def.sortingOrder,
        0,
      );
      batch.useTrailUV2 = Boolean(def.useUV2);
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
    for (const def of effect.lineRenderers ?? []) {
      if (this.culledLodNodes.has(def.node)) continue;
      const nodeMatrix = mat4.create();
      const { active } = effectNodeToRoot(effect, def.node, nodeMatrix);
      if (!(this.pose ? this.pose.canBeActive(def.node) : active)) continue;
      const material = def.material ? resources.materials[def.material] : undefined;
      if (!material) {
        this.skipped.unresolvedRenderers++;
        continue;
      }
      const batch = ribbonBatch(
        `${batchKeyPrefix}:lineRenderer:${this.lines.length}`,
        this.entityId,
        material,
        def.alignment === 'transformZ' ? 'local' : 'view',
        def.sortingOrder,
        0,
      );
      this.batches.push(batch);
      this.lines.push({
        node: def.node,
        simulation: new LineRendererSimulation(def),
        batch,
        nodeMatrix,
        restActive: active,
        keysLine: this.pose?.drivesLine(def.node) ?? false,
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
          deathRiders: [],
          inheritance:
            sub.type === 'birth' && inherits ? { particle: createParentParticle(), inherit } : null,
        });
      }
    }
  }

  // Runs the sub-emitters on the step just simulated
  private subEmit(): void {
    for (const link of this.links) {
      const { parent, child } = link;
      const dt = parent.lastStepDt > 0 ? parent.lastStepDt : PARTICLE_STEP;
      if (link.type === 'death') {
        // Advance existing death riders over this step
        let keep = 0;
        for (let r = 0; r < link.deathRiders.length; r++) {
          const rider = link.deathRiders[r];
          const prev = rider.elapsed;
          const next = prev + dt;
          child.emitSubEmitterStep(rider, prev, next, rider.pos, rider.pos, rider.parent);
          rider.elapsed = next;
          if (!child.subEmitterDone(next)) {
            link.deathRiders[keep++] = rider;
          }
        }
        link.deathRiders.length = keep;

        // Spawn a new rider for each dying parent particle that passes probability
        const deaths = parent.deaths;
        for (let i = 0; i < deaths.length; i += 3) {
          if (!child.chance(link.probability)) continue;
          const pos = vec3.fromValues(deaths[i], deaths[i + 1], deaths[i + 2]);
          const rider: DeathRider = { pos, elapsed: 0, rate: 0, distance: 0, parent: null };
          child.emitSubEmitterStep(rider, 0, dt, pos, pos, null);
          rider.elapsed = dt;
          if (!child.subEmitterDone(dt)) {
            link.deathRiders.push(rider);
          }
        }
        continue;
      }
      const step = this.steps;
      parent.forEachParticle((id, age, previous, current, index) => {
        let rider = link.riders.get(id);
        if (!rider) {
          rider = {
            rate: 0,
            distance: 0,
            emits: child.chance(link.probability),
            step,
            lastAge: 0,
          };
          link.riders.set(id, rider);
        }
        rider.step = step;
        if (rider.emits && age > rider.lastAge) {
          if (link.inheritance) parent.readParent(index, link.inheritance.particle);
          child.emitSubEmitterStep(rider, rider.lastAge, age, previous, current, link.inheritance);
        }
        rider.lastAge = age;
      });
      for (const [id, rider] of link.riders) if (rider.step !== step) link.riders.delete(id);
    }
  }

  // One batch per drawn submesh of each mesh of a mesh-mode renderer; shares the system's
  // instance buffer when there is only one mesh, or builds per-mesh batch groups when > 1.
  private createBatches(
    def: VfxEffect['systems'][number],
    index: number,
    resources: ParticleEffectResources,
    batchKeyPrefix: string,
  ): { batches: ParticleBatch[]; meshBatches?: ParticleBatch[][] } {
    const renderer = def.renderer;
    const mode = renderer.mode;
    if (mode === 'none') return { batches: [] };
    const materials = [renderer.material, ...(renderer.submeshMaterials ?? [])];
    const sheet = def.textureSheet;
    const hasFlipAxes = renderer.flip[0] !== 0 || renderer.flip[1] !== 0 || renderer.flip[2] !== 0;

    const buildMeshSubmeshes = (
      submeshes: { geometryId: string; geometry: ParticleBatch['meshGeometry'] }[] | undefined,
      meshIdx: number | undefined,
    ): ParticleBatch[] => {
      const parts = mode === 'mesh' ? (submeshes ?? []) : [undefined];
      return parts.flatMap((mesh, submesh): ParticleBatch[] => {
        const name = materials[submesh];
        const material = name ? resources.materials[name] : undefined;
        if (!material) return [];
        const meshSuffix = meshIdx !== undefined ? `:m${meshIdx}` : '';
        return [
          {
            batchKey: `${batchKeyPrefix}:${index}${meshSuffix}${submesh ? `:${submesh}` : ''}`,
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
            cameraVelocityScale: renderer.cameraVelocityScale,
            minParticleSize: renderer.minParticleSize,
            maxParticleSize: renderer.maxParticleSize,
            screenSize:
              mode === 'billboard'
                ? [renderer.minParticleSize, renderer.maxParticleSize]
                : undefined,
            hasOddFlip: hasFlipAxes,
            sheetTiles: sheet ? [Math.max(1, sheet.tilesX), Math.max(1, sheet.tilesY)] : [1, 1],
            vertexStreams: [...renderer.vertexStreams],
            count: 0,
            instances: new Float32Array(0),
            sortingLayer: renderer.sortingLayer,
            sortingOrder: renderer.sortingOrder,
            sortingFudge: renderer.sortingFudge,
            rendererPriority: renderer.rendererPriority,
            center: [0, 0, 0],
            worldMatrix: mat4.create(),
          },
        ];
      });
    };

    if (mode === 'mesh' && renderer.meshes && renderer.meshes.length > 1) {
      const meshBatches = renderer.meshes.map((entry, mIdx) =>
        buildMeshSubmeshes(resources.meshes?.[entry.mesh], mIdx),
      );
      const batches = meshBatches.flat();
      if (batches.length === 0) {
        this.skipped.unresolvedRenderers++;
        return { batches };
      }
      return { batches, meshBatches };
    }

    const singleMesh = renderer.meshes?.[0]?.mesh ?? renderer.mesh;
    const submeshes = mode === 'mesh' && singleMesh ? resources.meshes?.[singleMesh] : undefined;
    const batches = buildMeshSubmeshes(submeshes, undefined);
    if (batches.length === 0) this.skipped.unresolvedRenderers++;
    return { batches };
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
    const batch = ribbonBatch(
      `${batchKeyPrefix}:${index}:trail`,
      this.entityId,
      material,
      'view',
      def.renderer.sortingOrder,
      def.renderer.sortingFudge,
    );
    batch.sortingLayer = def.renderer.sortingLayer;
    batch.rendererPriority = def.renderer.rendererPriority;
    return batch;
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
    const fadeStart =
      this.hasAutoFade && this.stopEmittingAtVal !== undefined
        ? Math.min(this.fadeStart, this.stopEmittingAtVal)
        : this.fadeStart;
    if (t >= fadeStart) {
      alpha = this.fadeOut > 0 ? Math.min(alpha, 1 - (t - fadeStart) / this.fadeOut) : 0;
    }
    return Math.min(1, Math.max(0, alpha));
  }

  private isOverlayHeld(): boolean {
    if (this.stopEmittingAtVal === undefined) return true;
    const fadeWindow = this.hasAutoFade ? this.fadeOut : 0;
    return this.effectTime < this.stopEmittingAtVal + fadeWindow;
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
    for (const link of this.links) {
      link.riders.clear();
      link.deathRiders.length = 0;
    }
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
    worldUnitsPerMetre = 1,
  ): void {
    const units = worldUnitsPerMetre > 0 ? worldUnitsPerMetre : 1;
    const invUnits = 1 / units;
    this.worldUnitsPerMetre = units;
    this.stopEmittingAtVal = stopEmittingAt;
    this.effectTime = Math.max(0, target);
    this.stop = this.stopsAt(stopEmittingAt);
    mat4.copy(this.worldFrameRoot, root);
    scaleAffine(this.frameRoot, root, invUnits);
    this.lastRoot ??= mat4.clone(this.frameRoot);
    if (!this.started) {
      if (this.steps > 0 || this.remainder > 0) this.reset();
      mat4.copy(this.lastRoot, this.frameRoot);
      return;
    }
    const delay = this.delay;
    target = this.effectTime - delay;
    const goal = Math.floor(target / PARTICLE_STEP + 1e-6);
    if (goal < this.steps) this.reset();

    const fromStep = this.steps;
    const last = Math.min(goal, this.steps + PARTICLE_MAX_STEPS_PER_FRAME);
    if (this.steps < last) {
      if (poses) {
        poses.rootAt(delay + this.steps * PARTICLE_STEP, this.rootEnd);
        if (invUnits !== 1) scaleAffine(this.rootEnd, this.rootEnd, invUnits);
      } else {
        mat4.copy(this.rootEnd, this.lastRoot ?? this.frameRoot);
      }
      mat4.copy(this.interpolateFrom, this.rootEnd);
      this.poseNodes(delay + this.steps * PARTICLE_STEP);
    }
    const input = this.stepInput;
    const stopAt = this.stopsEmittingAt(stopEmittingAt);
    const hasHelpers =
      this.followBoneByNode.size > 0 ||
      this.billboardByNode.size > 0 ||
      this.quadScreenFitByNode.size > 0 ||
      this.scaleByFovByNode.size > 0;
    while (this.steps < last) {
      const next = this.steps + 1;
      const stepStartTime = delay + this.steps * PARTICLE_STEP;
      const stepEndTime = delay + next * PARTICLE_STEP;
      mat4.copy(this.rootStart, this.rootEnd);
      if (poses) {
        poses.rootAt(stepEndTime, this.rootEnd);
        if (invUnits !== 1) scaleAffine(this.rootEnd, this.rootEnd, invUnits);
      } else {
        const span = goal - fromStep;
        lerpMatrix(
          this.rootEnd,
          this.interpolateFrom,
          this.frameRoot,
          span > 0 ? (next - fromStep) / span : 1,
        );
      }
      this.poseNodes(stepEndTime);
      input.emitting = stepStartTime < stopAt;
      if (this.hasExternalForceSystems) {
        this.collectExternalForces(stepEndTime);
        input.forceFields = this.activeForceFields;
        input.windMotors = this.placedWinds;
      } else {
        input.forceFields = undefined;
        input.windMotors = undefined;
      }
      for (const system of this.systems) {
        if (!system.active || !system.playing) continue;
        if (hasHelpers) {
          this.placeNodeWorld(
            system.node,
            this.rootStart,
            this.cameraWorld,
            input.previous,
            0,
            stepStartTime,
          );
          this.placeNodeWorld(
            system.node,
            this.rootEnd,
            this.cameraWorld,
            input.current,
            0,
            stepEndTime,
          );
        } else {
          mat4.multiply(input.previous, this.rootStart, system.nodeStart);
          mat4.multiply(input.current, this.rootEnd, system.nodeEnd);
        }
        if (system.simulation.custom && system.customStart && system.customEnd) {
          const customNode = system.simulation.def.customSimulationSpaceNode!;
          const spacePrev = (input.spacePrevious ??= mat4.create());
          const spaceCurr = (input.spaceCurrent ??= mat4.create());
          if (hasHelpers) {
            this.placeNodeWorld(
              customNode,
              this.rootStart,
              this.cameraWorld,
              spacePrev,
              0,
              stepStartTime,
            );
            this.placeNodeWorld(
              customNode,
              this.rootEnd,
              this.cameraWorld,
              spaceCurr,
              0,
              stepEndTime,
            );
          } else {
            mat4.multiply(spacePrev, this.rootStart, system.customStart);
            mat4.multiply(spaceCurr, this.rootEnd, system.customEnd);
          }
        } else {
          input.spacePrevious = undefined;
          input.spaceCurrent = undefined;
        }
        system.simulation.step(PARTICLE_STEP, input);
      }
      this.steps = next;
      if (this.links.length) this.subEmit();
      if (this.trails.length) this.layTrails(stepEndTime);
    }
    this.remainder = this.steps === goal ? target - goal * PARTICLE_STEP : 0;
    mat4.copy(this.lastRoot, this.frameRoot);
  }

  /**
   * Sets the current camera world matrix (`inverse(viewMatrix)`) and optional active camera lens
   * metadata (`fovRad`, `aspect`, `near`, `far`, `forward`) for depth sorting and camera-space helpers.
   */
  setCameraWorld(world: mat4 | undefined, lens?: ActiveCameraLens): void {
    this.cameraWorld = world;
    this.cameraLens = lens;
  }

  /**
   * Sets runtime-resolved world matrices (in world units) for `followBones` entries whose
   * `targetNode === -1` and `targetPath` resolves to a host skeleton bone or active camera.
   */
  setFollowBoneTargets(targets: ReadonlyMap<number, mat4> | undefined): void {
    this.externalFollowTargets = targets;
  }

  /** Whether this effect defines any `HGWindMotor` components. */
  get hasWindMotors(): boolean {
    return (this.effect.windMotors?.length ?? 0) > 0;
  }

  /**
   * Accumulates world-space wind velocity (m/s) from all active `HGWindMotor`s in this effect at
   * `worldPos` (world units) into `out`.
   */
  sampleWindMotors(worldPos: vec3, out: vec3): boolean {
    if (!this.onStage || !this.effect.windMotors?.length) return false;
    this.collectWindMotors(this.effectTime, this.frameRoot, this.placedWinds);
    const invUnits = this.worldUnitsPerMetre > 0 ? 1 / this.worldUnitsPerMetre : 1;
    const point: Physics.Vec3 = [
      worldPos[0] * invUnits,
      worldPos[1] * invUnits,
      worldPos[2] * invUnits,
    ];
    let hit = false;
    for (let i = 0; i < this.placedWinds.length; i++) {
      if (Physics.Wind.addVelocity(out, this.placedWinds[i], point)) hit = true;
    }
    return hit;
  }

  /** Whether the effect root lies inside `effect.logic.distanceLodInfos` for `cameraPos` (world units). */
  withinDistanceLod(cameraPos: vec3 | undefined): boolean {
    return isWithinDistanceLod(
      this.effect,
      this.worldFrameRoot[12],
      this.worldFrameRoot[13],
      this.worldFrameRoot[14],
      cameraPos,
      this.worldUnitsPerMetre,
    );
  }

  private collectExternalForces(time: number): void {
    this.activeForceFields.length = 0;
    if (this.pose) this.pose.at(time, this.stop);
    for (const ff of this.effect.forceFields ?? []) {
      if (ff.enabled === false || this.culledLodNodes.has(ff.node)) continue;
      const worldMatrix = mat4.create();
      const active = this.placeNodeWorld(
        ff.node,
        this.rootEnd,
        this.cameraWorld,
        worldMatrix,
        0,
        time,
      );
      if (!active) continue;
      const invWorld = mat4.create();
      if (!mat4.invert(invWorld, worldMatrix)) continue;
      const rotWorld = mat3.fromMat4(mat3.create(), worldMatrix);
      // Normalize columns of rotWorld so parent scale does not scale directional force/gravity.
      for (let c = 0; c < 3; c++) {
        const o = c * 3;
        const len = Math.hypot(rotWorld[o], rotWorld[o + 1], rotWorld[o + 2]);
        if (len > 1e-6) {
          rotWorld[o] /= len;
          rotWorld[o + 1] /= len;
          rotWorld[o + 2] /= len;
        }
      }
      this.activeForceFields.push({ def: ff, worldMatrix, invWorld, rotWorld });
    }
    this.collectWindMotors(time, this.rootEnd, this.placedWinds);
  }

  private collectWindMotors(
    time: number,
    root: mat4,
    out: Physics.Wind.PlacedMotor[],
  ): void {
    out.length = 0;
    const motors = this.effect.windMotors;
    if (!motors?.length) return;
    if (this.pose) this.pose.at(time, this.stop);
    for (const motor of motors) {
      if (this.culledLodNodes.has(motor.node)) continue;
      const blowing = this.pose
        ? this.pose.windAt(motor)
        : effectNodeToRoot(this.effect, motor.node, this.frameNode).active &&
            motor.enabled &&
            motor.speed !== 0
          ? motor
          : undefined;
      if (!blowing) continue;
      const active = this.placeNodeWorld(
        motor.node,
        root,
        this.cameraWorld,
        this.systemMatrix,
        0,
        time,
      );
      if (!active) continue;
      const placed = placedWindMotor(blowing, this.systemMatrix, 1);
      if (placed) out.push(placed);
    }
  }

  // Lays every trail renderer's position at effect time `time`, the end of the step just
  // simulated (the pose and rootEnd are there)
  private layTrails(time: number): void {
    const hasHelpers =
      this.followBoneByNode.size > 0 ||
      this.billboardByNode.size > 0 ||
      this.quadScreenFitByNode.size > 0 ||
      this.scaleByFovByNode.size > 0;
    if (this.pose) this.pose.at(time, this.stop);
    for (const trail of this.trails) {
      let active: boolean;
      if (hasHelpers) {
        active = this.placeNodeWorld(
          trail.node,
          this.rootEnd,
          this.cameraWorld,
          this.systemMatrix,
          0,
          time,
        );
      } else {
        active = this.pose
          ? this.pose.nodeToRoot(trail.node, this.frameNode)
          : (mat4.copy(this.frameNode, trail.nodeMatrix), trail.restActive);
        mat4.multiply(this.systemMatrix, this.rootEnd, this.frameNode);
      }
      if (trail.keysTrail) this.pose?.trailAt(trail.node, trail.simulation.keys);
      const enabled = this.pose
        ? this.pose.enabledAt(trail.node, trail.simulation.def.enabled !== false)
        : trail.simulation.def.enabled !== false;
      trail.simulation.step(time, this.systemMatrix, active, enabled);
    }
  }

  // Moves every system's node pose on to effect time `time`: the end pose becomes the start
  private poseNodes(time: number): void {
    const pose = this.pose;
    const hasFollow = this.followBoneByNode.size > 0;
    if (!pose && !hasFollow) return;
    if (pose) pose.at(time, this.stop);
    for (const system of this.systems) {
      mat4.copy(system.nodeStart, system.nodeEnd);
      const active = hasFollow
        ? this.nodeToRoot(system.node, system.nodeEnd, time)
        : pose!.nodeToRoot(system.node, system.nodeEnd);
      if (
        system.customStart &&
        system.customEnd &&
        system.simulation.def.customSimulationSpaceNode !== undefined
      ) {
        mat4.copy(system.customStart, system.customEnd);
        const customNode = system.simulation.def.customSimulationSpaceNode;
        if (hasFollow) this.nodeToRoot(customNode, system.customEnd, time);
        else pose!.nodeToRoot(customNode, system.customEnd);
      }
      if (pose && system.keysEmission) pose.emissionAt(system.node, system.simulation.emissionKeys);
      if (pose && system.keysParticleSystem) {
        pose.particleSystemAt(system.node, system.simulation.psKeys);
      }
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
   * The transform from node `index` to the effect root at `time` (defaults to the time the last
   * advance reached), into `out`, and whether the node's chain is active then. Applies ancestor
   * & self VFXFollowBoneTool components when present.
   */
  nodeToRoot(index: number, out: mat4, time = this.effectTime): boolean {
    if (this.followBoneByNode.size === 0) {
      return this.rawNodeToRoot(index, out, time);
    }
    return this.placeNodeWorld(index, this.identityMat, undefined, out, 0, time, 1);
  }

  private rawNodeToRoot(index: number, out: mat4, time = this.effectTime): boolean {
    if (this.pose) {
      this.pose.at(time, this.stop);
      return this.pose.nodeToRoot(index, out);
    }
    return effectNodeToRoot(this.effect, index, out).active;
  }

  private nodeLocal(index: number, out: mat4, time = this.effectTime): boolean {
    if (this.pose) {
      this.pose.at(time, this.stop);
      return this.pose.nodeLocal(index, out);
    }
    const node = this.effect.nodes[index];
    if (!node) {
      mat4.identity(out);
      return false;
    }
    quat.normalize(this.helperScratchQuat, node.rotation);
    mat4.fromRotationTranslationScale(out, this.helperScratchQuat, node.position, node.scale);
    return node.active;
  }

  /**
   * Places node `index` in world space (`root * nodeToRoot`), evaluating ancestor and self
   * VFXFollowBoneTool, VFXScaleByFOV, VFXQuadScreenFit, and VFXBillBoard components.
   */
  placeNodeWorld(
    index: number,
    root: mat4,
    cameraWorld: mat4 | undefined,
    out: mat4,
    depth = 0,
    time = this.effectTime,
    rootUnitsPerMetre = root === this.worldFrameRoot ? this.worldUnitsPerMetre : 1,
  ): boolean {
    if (
      this.followBoneByNode.size === 0 &&
      this.billboardByNode.size === 0 &&
      this.quadScreenFitByNode.size === 0 &&
      this.scaleByFovByNode.size === 0
    ) {
      const active = this.rawNodeToRoot(index, this.helperScratchMat2, time);
      mat4.multiply(out, root, this.helperScratchMat2);
      return active;
    }

    // Build root -> ... -> index chain (local array so recursive followBone calls stay isolated)
    const chain: number[] = [];
    const maxNodes = this.effect.nodes.length;
    for (let n = index, guard = 0; n >= 0 && n < maxNodes && guard < maxNodes; guard++) {
      chain.push(n);
      n = this.effect.nodes[n].parent;
    }

    mat4.copy(out, root);
    let active = true;
    const localMat = mat4.create();
    const parentWorld = mat4.create();

    for (let k = chain.length - 1; k >= 0; k--) {
      const n = chain[k];
      mat4.copy(parentWorld, out);
      if (!this.nodeLocal(n, localMat, time)) active = false;
      mat4.multiply(out, out, localMat);

      const fb = this.followBoneByNode.get(n);
      if (fb && depth < 4) {
        let hasTarget = false;
        const targetMat = mat4.create();
        if (fb.targetNode >= 0 && fb.targetNode < maxNodes && fb.targetNode !== n) {
          this.placeNodeWorld(fb.targetNode, root, cameraWorld, targetMat, depth + 1, time);
          hasTarget = true;
        } else if (fb.targetNode === -1 && fb.targetPath) {
          const extTarget = this.externalFollowTargets?.get(n);
          if (extTarget) {
            if (root === this.identityMat) {
              // Convert world-space bone matrix into metre-space effect root coordinates
              if (mat4.invert(this.helperScratchMat2, this.worldFrameRoot)) {
                mat4.multiply(targetMat, this.helperScratchMat2, extTarget);
              } else {
                mat4.copy(targetMat, extTarget);
              }
            } else {
              mat4.copy(targetMat, extTarget);
              if (rootUnitsPerMetre !== this.worldUnitsPerMetre && this.worldUnitsPerMetre > 0) {
                const s = rootUnitsPerMetre / this.worldUnitsPerMetre;
                targetMat[12] *= s;
                targetMat[13] *= s;
                targetMat[14] *= s;
              }
            }
            hasTarget = true;
          }
        }
        if (hasTarget) {
          mat4.getTranslation(this.helperScratchPos, targetMat);
          mat4.getScaling(this.helperScratchScale, out);
          if (fb.followRotation) {
            mat4.getRotation(this.helperScratchRot, targetMat);
            quat.normalize(this.helperScratchRot, this.helperScratchRot);
          } else {
            mat4.getRotation(this.helperScratchRot, out);
            quat.normalize(this.helperScratchRot, this.helperScratchRot);
          }
          mat4.fromRotationTranslationScale(
            out,
            this.helperScratchRot,
            this.helperScratchPos,
            this.helperScratchScale,
          );
        }
      }

      const sfv = this.scaleByFovByNode.get(n);
      if (sfv && sfv.enabled !== false) {
        this.applyScaleByFov(sfv, parentWorld, out);
      }

      const qsf = this.quadScreenFitByNode.get(n);
      if (qsf && qsf.enabled !== false && cameraWorld) {
        this.applyQuadScreenFit(qsf, cameraWorld, rootUnitsPerMetre, out);
      }

      const bb = this.billboardByNode.get(n);
      if (bb && cameraWorld) {
        const restEnabled = bb.enabled !== false;
        const bbEnabled = this.pose
          ? (this.pose.at(time, this.stop),
            this.pose.billboardAt(n, bb.rotation, restEnabled, this.helperScratchEuler))
          : (vec3.set(this.helperScratchEuler, bb.rotation[0], bb.rotation[1], bb.rotation[2]),
            restEnabled);
        if (bbEnabled) {
          this.applyBillboard(bb, parentWorld, cameraWorld, out);
        }
      }
    }
    return active;
  }

  private applyScaleByFov(sfv: VfxScaleByFov, parentWorld: mat4, out: mat4): void {
    const fovRad = this.cameraLens?.fovRad ?? Math.PI / 4;
    const defRad = (sfv.defaultFOV * Math.PI) / 180;
    const defTan = sfv.defaultFOV > 0 ? Math.tan(defRad * 0.5) : 1;
    const fovScale = defTan > 1e-6 ? Math.tan(Math.max(fovRad * 0.5, 1e-4)) / defTan : 1;
    mat4.getTranslation(this.helperScratchPos, out);
    mat4.getRotation(this.helperScratchRot, out);
    quat.normalize(this.helperScratchRot, this.helperScratchRot);
    mat4.getScaling(this.helperScratchScale, parentWorld);
    vec3.set(
      this.helperScratchScale,
      this.helperScratchScale[0] * sfv.defaultScale[0] * fovScale,
      this.helperScratchScale[1] * sfv.defaultScale[1] * fovScale,
      this.helperScratchScale[2] * sfv.defaultScale[2] * fovScale,
    );
    mat4.fromRotationTranslationScale(
      out,
      this.helperScratchRot,
      this.helperScratchPos,
      this.helperScratchScale,
    );
  }

  private applyQuadScreenFit(
    qsf: VfxQuadScreenFit,
    cameraWorld: mat4,
    rootUnitsPerMetre: number,
    out: mat4,
  ): void {
    const fovRad = this.cameraLens?.fovRad ?? Math.PI / 4;
    const aspect = this.cameraLens?.aspect ?? 16 / 9;
    const camRight = vec3.fromValues(cameraWorld[0], cameraWorld[1], cameraWorld[2]);
    const camUp = vec3.fromValues(cameraWorld[4], cameraWorld[5], cameraWorld[6]);
    const camBack = vec3.fromValues(cameraWorld[8], cameraWorld[9], cameraWorld[10]);
    vec3.normalize(camRight, camRight);
    vec3.normalize(camUp, camUp);
    vec3.normalize(camBack, camBack);
    const camFwd = vec3.negate(vec3.create(), camBack);

    const camPosScale = rootUnitsPerMetre / this.worldUnitsPerMetre;
    const camPos = vec3.fromValues(
      cameraWorld[12] * camPosScale,
      cameraWorld[13] * camPosScale,
      cameraWorld[14] * camPosScale,
    );

    mat4.getTranslation(this.helperScratchPos, out);
    let dist: number;
    if (qsf.useFixedDistance) {
      dist = qsf.distanceToCamera * rootUnitsPerMetre;
    } else {
      const dx = this.helperScratchPos[0] - camPos[0];
      const dy = this.helperScratchPos[1] - camPos[1];
      const dz = this.helperScratchPos[2] - camPos[2];
      dist = Math.max(dx * camFwd[0] + dy * camFwd[1] + dz * camFwd[2], 1e-3);
    }

    const viewHeight = 2 * dist * Math.tan(Math.max(fovRad * 0.5, 1e-4));
    const viewWidth = viewHeight * aspect;

    if (qsf.keepInFrontOfCamera) {
      const vx = qsf.screenViewportPos[0] - 0.5;
      const vy = qsf.screenViewportPos[1] - 0.5;
      vec3.copy(this.helperScratchPos, camPos);
      vec3.scaleAndAdd(this.helperScratchPos, this.helperScratchPos, camFwd, dist);
      vec3.scaleAndAdd(this.helperScratchPos, this.helperScratchPos, camRight, vx * viewWidth);
      vec3.scaleAndAdd(this.helperScratchPos, this.helperScratchPos, camUp, vy * viewHeight);
    }

    const rotOffset = eulerDegZXY(
      this.helperScratchQuat,
      qsf.rotation[0],
      qsf.rotation[1],
      qsf.rotation[2],
    );
    if (qsf.rotateToCamera) {
      quat.fromMat3(
        this.helperScratchRot,
        mat3.fromValues(
          camRight[0],
          camRight[1],
          camRight[2],
          camUp[0],
          camUp[1],
          camUp[2],
          camBack[0],
          camBack[1],
          camBack[2],
        ),
      );
      quat.multiply(this.helperScratchRot, this.helperScratchRot, rotOffset);
    } else {
      mat4.getRotation(this.helperScratchRot, out);
      quat.normalize(this.helperScratchRot, this.helperScratchRot);
      quat.multiply(this.helperScratchRot, this.helperScratchRot, rotOffset);
    }

    const refSize =
      qsf.uniformReference === 0
        ? viewWidth
        : qsf.uniformReference === 1
          ? viewHeight
          : Math.min(viewWidth, viewHeight);
    if (qsf.scaleFitMode === 1) {
      const s = refSize * qsf.uniformScaleMultiplier;
      vec3.set(this.helperScratchScale, s, s, s);
    } else {
      vec3.set(
        this.helperScratchScale,
        viewWidth * qsf.uniformScaleMultiplier,
        viewHeight * qsf.uniformScaleMultiplier,
        refSize * qsf.uniformScaleMultiplier,
      );
    }
    mat4.fromRotationTranslationScale(
      out,
      this.helperScratchRot,
      this.helperScratchPos,
      this.helperScratchScale,
    );
  }

  private applyBillboard(bb: VfxBillboard, parentWorld: mat4, cameraWorld: mat4, out: mat4): void {
    mat4.getTranslation(this.helperScratchPos, out);
    mat4.getScaling(this.helperScratchScale, out);

    // Camera's +Z column in right-handed WebGPU faces toward the viewer (opposite view forward).
    const camRight = vec3.fromValues(cameraWorld[0], cameraWorld[1], cameraWorld[2]);
    const camUp = vec3.fromValues(cameraWorld[4], cameraWorld[5], cameraWorld[6]);
    const camToward = vec3.fromValues(cameraWorld[8], cameraWorld[9], cameraWorld[10]);
    vec3.normalize(camRight, camRight);
    vec3.normalize(camUp, camUp);
    vec3.normalize(camToward, camToward);

    const offsetQ = eulerDegZXY(
      quat.create(),
      this.helperScratchEuler[0],
      this.helperScratchEuler[1],
      this.helperScratchEuler[2],
    );
    const basisQ = this.helperScratchRot;
    if (bb.mode === 'billboard') {
      quat.fromMat3(
        basisQ,
        mat3.fromValues(
          camRight[0],
          camRight[1],
          camRight[2],
          camUp[0],
          camUp[1],
          camUp[2],
          camToward[0],
          camToward[1],
          camToward[2],
        ),
      );
      quat.multiply(basisQ, basisQ, offsetQ);
    } else if (bb.mode === 'vertical') {
      const yawDeg = (Math.atan2(camToward[0], camToward[2]) * 180) / Math.PI;
      eulerDegZXY(
        basisQ,
        this.helperScratchEuler[0],
        yawDeg + this.helperScratchEuler[1],
        this.helperScratchEuler[2],
      );
    } else {
      // lockUpAxis / parentUpAxis: project camera axis onto plane orthogonal to reference up
      const refUp =
        bb.mode === 'parentUpAxis'
          ? vec3.fromValues(parentWorld[4], parentWorld[5], parentWorld[6])
          : vec3.fromValues(out[4], out[5], out[6]);
      if (vec3.length(refUp) < 1e-5) vec3.set(refUp, 0, 1, 0);
      else vec3.normalize(refUp, refUp);
      const proj = vec3.scaleAndAdd(vec3.create(), camToward, refUp, -vec3.dot(camToward, refUp));
      if (vec3.squaredLength(proj) > 1e-6) {
        vec3.normalize(proj, proj);
        const right = vec3.cross(vec3.create(), refUp, proj);
        vec3.normalize(right, right);
        quat.fromMat3(
          basisQ,
          mat3.fromValues(
            right[0],
            right[1],
            right[2],
            refUp[0],
            refUp[1],
            refUp[2],
            proj[0],
            proj[1],
            proj[2],
          ),
        );
        if (bb.mode === 'parentUpAxis') quat.multiply(basisQ, basisQ, offsetQ);
      } else {
        mat4.getRotation(basisQ, out);
      }
    }
    quat.normalize(basisQ, basisQ);
    mat4.fromRotationTranslationScale(out, basisQ, this.helperScratchPos, this.helperScratchScale);
  }

  /**
   * Combined material override on node `index`'s mesh/screen renderer: clip-animated material
   * properties + VFXSequenceFrame `_MainTex_ST` + VFXBackFaceHide & autoFade `_TintColorAlpha`.
   */
  meshMaterialOverride(
    index: number,
    worldMatrix?: mat4,
    cameraPos?: vec3,
  ): RenderMaterialOverride | undefined {
    const animated = this.materialAt(index);
    const seqSt = this.sequenceFrameSt(index);
    let alphaScale = this.alpha;
    if (worldMatrix && cameraPos) {
      const bf = this.findBackFaceHide(index);
      if (bf) {
        const pos = mat4.getTranslation(this.helperScratchPos, worldMatrix);
        const toCam = vec3.subtract(vec3.create(), cameraPos, pos);
        const len = vec3.length(toCam);
        if (len > 1e-5) {
          vec3.scale(toCam, toCam, 1 / len);
          const fwd = vec3.fromValues(worldMatrix[8], worldMatrix[9], worldMatrix[10]);
          const flen = vec3.length(fwd);
          if (flen > 1e-5) vec3.scale(fwd, fwd, 1 / flen);
          const a = Math.min(1, Math.max(0, vec3.dot(toCam, fwd) / Math.max(bf.fadeRange, 0.01)));
          alphaScale *= a;
        }
      }
    }
    if (!animated && !seqSt && alphaScale >= 0.9999) return undefined;
    const fadedAlpha = alphaScale < 0.9999 ? alphaScale : undefined;
    return {
      keywords: animated?.keywords ?? [],
      floats: { ...(animated?.floats ?? {}) },
      vectors: { ...(animated?.vectors ?? {}) },
      textures: animated?.textures ?? {},
      mainTexST: seqSt,
      alphaScale: fadedAlpha,
      ditherAlpha: fadedAlpha,
    };
  }

  // Finds a VFXBackFaceHide on `index` or any ancestor (scans hierarchy downward)
  private findBackFaceHide(index: number): VfxBackFaceHide | undefined {
    if (this.backFaceHideByNode.size === 0) return undefined;
    for (let n = index, guard = 0; n >= 0 && guard < this.effect.nodes.length; guard++) {
      const bf = this.backFaceHideByNode.get(n);
      if (bf) return bf;
      n = this.effect.nodes[n]?.parent ?? -1;
    }
    return undefined;
  }

  // Flipbook `_MainTex_ST` calculation
  private sequenceFrameSt(index: number): [number, number, number, number] | undefined {
    const sf = this.sequenceFrameByNode.get(index);
    if (!sf || sf.rowCount <= 0 || sf.colCount <= 0) return undefined;
    const restEnabled = sf.enabled !== false;
    let displayFrame = sf.displayFrame;
    let firstFrame = sf.firstFrame;
    let enabled = restEnabled;
    if (this.pose) {
      this.pose.at(this.effectTime, this.stop);
      enabled = this.pose.sequenceFrameAt(
        index,
        sf.displayFrame,
        sf.firstFrame,
        restEnabled,
        this.seqFrameScratch,
      );
      displayFrame = this.seqFrameScratch.displayFrame;
      firstFrame = this.seqFrameScratch.firstFrame;
    }
    if (!enabled) return undefined;
    const frameCount = sf.colCount * sf.rowCount;
    let raw: number;
    if (sf.autoPlayBack) {
      const denom = Math.max(frameCount - 0.01, 0.01);
      const x = (sf.playFPS / denom) * (this.effectTime - firstFrame) * sf.playSpeed;
      const schedule = x - Math.floor(x);
      raw = Math.floor(schedule * frameCount) + 1;
    } else {
      raw = Math.floor(displayFrame);
    }
    const curFrame = (((raw - 1) % frameCount) + frameCount) % frameCount;
    const rowFromTop = Math.floor(curFrame / sf.colCount);
    const curCol = curFrame - rowFromTop * sf.colCount;
    const curRow = sf.rowCount - 1 - rowFromTop;
    const cellW = 1 / sf.colCount;
    const cellH = 1 / sf.rowCount;
    return [
      (1 - sf.extendUV) * cellW,
      (1 - sf.extendUV) * cellH,
      curCol * cellW + cellW * sf.extendUV * 0.5,
      curRow * cellH + cellH * sf.extendUV * 0.5,
    ];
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
    if (!this.onStage || !this.isOverlayHeld()) return;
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
   * Resolves each of the effect's active post-process components into `out` by descending
   * priority: highest priority wins, and on a tie the newer component wins (while equal or
   * lower priority falls back to higher intensity when neither has an authored priority).
   */
  screenEffects(out: SceneScreenEffects): void {
    if (!this.onStage || !this.isOverlayHeld()) return;
    const state = this.screenEffect;
    for (const effect of this.effect.screenEffects ?? []) {
      let on: boolean;
      if (this.pose) {
        this.pose.at(this.effectTime, this.stop);
        on = this.pose.screenEffectAt(effect, state);
        this.nodeToRoot(effect.node, this.frameNode);
      } else {
        restScreenEffect(effect, state);
        on = effect.enabled && this.nodeToRoot(effect.node, this.frameNode);
      }
      if (!on) continue;
      const pri =
        effect.priority !== undefined || state.priority !== 0 ? state.priority : undefined;

      switch (effect.kind) {
        case 'radialBlur': {
          if (state.intensity <= 0) continue;
          if (
            !winsPriority(
              pri,
              out.radialBlur.priority,
              out.radialBlur.intensity > 0,
              state.intensity,
              out.radialBlur.intensity,
            )
          ) {
            continue;
          }
          let center: [number, number, number] | null = null;
          if (state.centerOnNode) {
            mat4.multiply(this.systemMatrix, this.worldFrameRoot, this.frameNode);
            center = [this.systemMatrix[12], this.systemMatrix[13], this.systemMatrix[14]];
          }
          out.radialBlur = {
            intensity: state.intensity,
            power: state.power,
            averageSteps: effect.averageSteps,
            center,
            priority: pri,
          };
          break;
        }
        case 'chromaticAberration': {
          if (state.intensity <= 0) continue;
          if (
            !winsPriority(
              pri,
              out.chromaticAberration.priority,
              out.chromaticAberration.intensity > 0,
              state.intensity,
              out.chromaticAberration.intensity,
            )
          ) {
            continue;
          }
          let center: [number, number, number] | null = null;
          if (state.centerOnNode) {
            mat4.multiply(this.systemMatrix, this.worldFrameRoot, this.frameNode);
            center = [this.systemMatrix[12], this.systemMatrix[13], this.systemMatrix[14]];
          }
          out.chromaticAberration = {
            intensity: state.intensity,
            averageSteps: effect.averageSteps,
            center,
            priority: pri,
          };
          break;
        }
        case 'vignette': {
          if (state.intensity <= 0) continue;
          if (
            !winsPriority(
              pri,
              out.vignette.priority,
              out.vignette.intensity > 0,
              state.intensity,
              out.vignette.intensity,
            )
          ) {
            continue;
          }
          out.vignette = {
            ...out.vignette,
            intensity: state.intensity,
            color: [state.color[0], state.color[1], state.color[2]],
            smoothness: state.smoothness,
            rounded: effect.rounded,
            blink: effect.blink,
            priority: pri,
            useIntensityWeightedBlend: effect.useIntensityWeightedBlend,
          };
          break;
        }
        case 'bwFlash': {
          if (state.bwSceneLerp <= 0) continue;
          if (!winsPriority(pri, out.bwFlash?.priority, Boolean(out.bwFlash?.active))) continue;
          out.bwFlash = {
            active: true,
            priority: pri,
            bwSceneLerp: state.bwSceneLerp,
            bwThreshold: state.bwThreshold,
            colorBias: state.colorBias,
            colorInverse: state.colorInverse,
            useFlashTex: effect.useFlashTex,
            centerPosition: [effect.centerPosition[0], effect.centerPosition[1]],
            flashTexture: effect.flashTexture
              ? (this.resources.textures?.[effect.flashTexture] ?? effect.flashTexture)
              : null,
            flashTextureWrap: effect.flashTextureWrap,
            flashTexTiling: [effect.flashTexTiling[0], effect.flashTexTiling[1]],
            flashTexOffset: [effect.flashTexOffset[0], effect.flashTexOffset[1]],
            flashTexSpeed: [effect.flashTexSpeed[0], effect.flashTexSpeed[1]],
            flashIntensity: [state.flashIntensity[0], state.flashIntensity[1]],
            useMaskTex: effect.useMaskTex,
            maskTexture: effect.maskTexture
              ? (this.resources.textures?.[effect.maskTexture] ?? effect.maskTexture)
              : null,
            maskTextureWrap: effect.maskTextureWrap,
            maskIntensity: state.maskIntensity,
            maskUsePolarUV: effect.maskUsePolarUV,
            maskTexTiling: [state.maskTexTiling[0], state.maskTexTiling[1]],
            maskTexOffset: [state.maskTexOffset[0], state.maskTexOffset[1]],
            flashColor: [state.flashColor[0], state.flashColor[1], state.flashColor[2]],
            backGroundColor: [
              state.backGroundColor[0],
              state.backGroundColor[1],
              state.backGroundColor[2],
            ],
          };
          break;
        }
        case 'colorAdjustments': {
          const isActive =
            Math.abs(state.saturation) > 1e-4 ||
            Math.abs(state.color[0] - 1) > 1e-4 ||
            Math.abs(state.color[1] - 1) > 1e-4 ||
            Math.abs(state.color[2] - 1) > 1e-4;
          if (!isActive) continue;
          if (
            !winsPriority(
              pri,
              out.colorAdjustments?.priority,
              Boolean(out.colorAdjustments?.active),
            )
          ) {
            continue;
          }
          out.colorAdjustments = {
            active: true,
            priority: pri,
            saturation: state.saturation,
            color: [state.color[0], state.color[1], state.color[2]],
          };
          break;
        }
        case 'characterBloom': {
          if (
            !winsPriority(pri, out.characterBloom?.priority, Boolean(out.characterBloom?.active))
          ) {
            continue;
          }
          out.characterBloom = {
            active: true,
            priority: pri,
            characterBloomEnabled: effect.characterBloomEnabled,
            threshold: state.threshold,
            intensity: state.intensity,
          };
          break;
        }
        case 'bloom': {
          if (!winsPriority(pri, out.bloom?.priority, Boolean(out.bloom?.active))) {
            continue;
          }
          out.bloom = {
            active: true,
            priority: pri,
            threshold: state.threshold,
            intensity: state.intensity,
            tint: [state.tint[0], state.tint[1], state.tint[2]],
            useAdditiveMode: effect.useAdditiveMode,
            additiveThreshold: state.additiveThreshold,
            additiveIntensity: state.additiveIntensity,
            additiveScatter: state.additiveScatter,
          };
          break;
        }
        case 'characterDirectionalLight': {
          if (
            !winsPriority(
              pri,
              out.characterDirectionalLight?.priority,
              Boolean(out.characterDirectionalLight?.active),
            )
          ) {
            continue;
          }
          mat4.multiply(this.systemMatrix, this.worldFrameRoot, this.frameNode);
          // Unity directional light shines along its node's +Z, so toward-light direction is -Z
          const dir = vec3.fromValues(
            -this.systemMatrix[8],
            -this.systemMatrix[9],
            -this.systemMatrix[10],
          );
          if (vec3.length(dir) > 1e-5) vec3.normalize(dir, dir);
          else vec3.set(dir, 0, 1, 0);
          out.characterDirectionalLight = {
            active: true,
            priority: pri,
            direction: [dir[0], dir[1], dir[2]],
            lightColor: [state.lightColor[0], state.lightColor[1], state.lightColor[2]],
            skinLightColor: [
              effect.skinLightColor[0],
              effect.skinLightColor[1],
              effect.skinLightColor[2],
            ],
            intensity: state.intensity,
            contrast: state.contrast,
            specularIntensity: state.specularIntensity,
            rampBias: state.rampBias,
            faceSdfBias: state.faceSdfBias,
            selfShadowRealisticMode: state.selfShadowRealisticMode,
            ignoreSceneShadow: effect.ignoreSceneShadow,
            customShadowTint: state.customShadowTint,
            customShadowTintColor: [
              state.customShadowTintColor[0],
              state.customShadowTintColor[1],
              state.customShadowTintColor[2],
            ],
            customShadowSkinTintColor: [
              effect.customShadowSkinTintColor[0],
              effect.customShadowSkinTintColor[1],
              effect.customShadowSkinTintColor[2],
            ],
            eyeBaseLight: state.eyeBaseLight,
            eyeHighlight: state.eyeHighlight,
            eyeScatterLight: state.eyeScatterLight,
            ignoreSceneAdditionalLights: effect.ignoreSceneAdditionalLights,
            ignoreSceneEnv: effect.ignoreSceneEnv,
          };
          break;
        }
        case 'characterRimLight': {
          if (
            !winsPriority(
              pri,
              out.characterRimLight?.priority,
              Boolean(out.characterRimLight?.active),
            )
          ) {
            continue;
          }
          out.characterRimLight = {
            active: true,
            priority: pri,
            rimLightColor: [state.rimLightColor[0], state.rimLightColor[1], state.rimLightColor[2]],
            rimAngle: state.rimAngle,
            rimIntensity: state.rimIntensity,
            rimWidth: state.rimWidth,
            rimFaceSuppression: state.rimFaceSuppression,
            rimAlbedo: state.rimAlbedo,
            rimMode: effect.rimMode,
            enableFaceRim: state.enableFaceRim,
            faceRimLightColor: [
              effect.faceRimLightColor[0],
              effect.faceRimLightColor[1],
              effect.faceRimLightColor[2],
            ],
            faceRimAngle: state.faceRimAngle,
            faceRimIntensity: state.faceRimIntensity,
          };
          break;
        }
        case 'cutsceneEffect': {
          if (effect.effectList.length === 0) continue;
          if (
            !winsPriority(pri, out.cutsceneEffect?.priority, Boolean(out.cutsceneEffect?.active))
          ) {
            continue;
          }
          out.cutsceneEffect = {
            active: true,
            priority: pri,
            totalXOffset: state.totalXOffset,
            totalYOffset: state.totalYOffset,
            lightIntensity: state.lightIntensity,
            darkIntensity: state.darkIntensity,
            effectList: effect.effectList,
          };
          break;
        }
        case 'screenMaterial': {
          if (!this.enabledAt(effect.node, true)) continue;
          const mat = this.resources.materials[effect.material];
          if (!mat) continue;
          const layer: SceneScreenMaterial = {
            active: true,
            priority: pri,
            entityId: this.entityId,
            materialKey: mat.materialKey,
            material: mat.material,
            override: this.meshMaterialOverride(effect.node),
            meshMode: effect.meshMode,
            gridMask: effect.gridMask,
          };
          (out.screenMaterials ??= []).push(layer);
          if (
            winsPriority(pri, out.screenMaterial?.priority, Boolean(out.screenMaterial?.active))
          ) {
            out.screenMaterial = layer;
          }
          break;
        }
      }
    }
    if (out.screenMaterials && out.screenMaterials.length > 1) {
      out.screenMaterials.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    }
    this.applyVolumes(out);
  }

  // Evaluates URP Volume and HGEnvironmentVolume components sorted by ascending priority,
  // applying enabled, weight, blendFactor, and animated track overrides.
  private applyVolumes(out: SceneScreenEffects): void {
    const volumes = this.effect.volumes;
    if (!volumes || volumes.length === 0) return;
    const ordered =
      volumes.length > 1 ? [...volumes].sort((a, b) => a.priority - b.priority) : volumes;
    const vState = this.volumeKeysScratch;
    for (const vol of ordered) {
      let on: boolean;
      if (this.pose) {
        this.pose.at(this.effectTime, this.stop);
        on = this.pose.volumeAt(vol, vState);
      } else {
        vState.weight = vol.weight;
        vState.blendFactor = vol.blendFactor ?? 1;
        on = vol.enabled && this.nodeToRoot(vol.node, this.frameNode);
      }
      if (!on) continue;
      const w = Math.min(Math.max(vState.weight * vState.blendFactor, 0), 1);
      if (w <= 0) continue;
      const pri = vol.priority;
      const lerpNum = (a: number, b: number) => a + (b - a) * w;
      const lerpV3 = (a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number] => [
        a[0] + (b[0] - a[0]) * w,
        a[1] + (b[1] - a[1]) * w,
        a[2] + (b[2] - a[2]) * w,
      ];

      if (
        vol.characterVolume &&
        winsPriority(pri, out.characterVolume?.priority, Boolean(out.characterVolume?.active))
      ) {
        const cv = vol.characterVolume;
        const prev = out.characterVolume;
        out.characterVolume = {
          ...(prev ?? {}),
          active: true,
          priority: pri,
          ...(cv.charMainLightControl !== undefined
            ? { charMainLightControl: cv.charMainLightControl }
            : {}),
          ...(cv.charMainLightMode !== undefined
            ? { charMainLightMode: cv.charMainLightMode }
            : {}),
          ...(cv.charCameraFollowMainLightBias
            ? {
                cameraFollowBias: [
                  lerpNum(prev?.cameraFollowBias?.[0] ?? 0, cv.charCameraFollowMainLightBias[0]),
                  lerpNum(prev?.cameraFollowBias?.[1] ?? 0, cv.charCameraFollowMainLightBias[1]),
                ],
              }
            : {}),
          ...(cv.charEnvLightMultiplier !== undefined
            ? {
                envLightMultiplier: lerpNum(
                  prev?.envLightMultiplier ?? 0.8,
                  cv.charEnvLightMultiplier,
                ),
              }
            : {}),
          ...(cv.charEnvShadowMultiplier !== undefined
            ? {
                envShadowMultiplier: lerpNum(
                  prev?.envShadowMultiplier ?? 0.8,
                  cv.charEnvShadowMultiplier,
                ),
              }
            : {}),
          ...(cv.charMainLightRangeBias !== undefined
            ? { rampBias: lerpNum(prev?.rampBias ?? -0.4, cv.charMainLightRangeBias) }
            : {}),
          ...(cv.charMainLightContrast !== undefined
            ? { contrast: lerpNum(prev?.contrast ?? 0.8, cv.charMainLightContrast) }
            : {}),
          ...(cv.charMainLightIntensity !== undefined
            ? { intensity: lerpNum(prev?.intensity ?? 0.9, cv.charMainLightIntensity) }
            : {}),
          ...(cv.charMainLightSpecularIntensity !== undefined
            ? {
                specularIntensity: lerpNum(
                  prev?.specularIntensity ?? 1,
                  cv.charMainLightSpecularIntensity,
                ),
              }
            : {}),
          ...(cv.charMainLightColor
            ? { lightColor: lerpV3(prev?.lightColor ?? [1, 1, 1], cv.charMainLightColor) }
            : {}),
          ...(cv.charSkinMainLightOverrideColor
            ? {
                skinLightColor: lerpV3(
                  prev?.skinLightColor ?? [1, 1, 1],
                  cv.charSkinMainLightOverrideColor,
                ),
              }
            : {}),
          ...(cv.charShadowTintColor
            ? {
                shadowTintColor: lerpV3(prev?.shadowTintColor ?? [1, 1, 1], cv.charShadowTintColor),
              }
            : {}),
          ...(cv.charSkinShadowTintColor
            ? {
                skinShadowTintColor: lerpV3(
                  prev?.skinShadowTintColor ?? [1, 1, 1],
                  cv.charSkinShadowTintColor,
                ),
              }
            : {}),
          ...(cv.charEyeBaseLightMultiplier !== undefined
            ? { eyeBaseLight: lerpNum(prev?.eyeBaseLight ?? 0, cv.charEyeBaseLightMultiplier) }
            : {}),
          ...(cv.charEyeHighlightMultiplier !== undefined
            ? { eyeHighlight: lerpNum(prev?.eyeHighlight ?? 0, cv.charEyeHighlightMultiplier) }
            : {}),
          ...(cv.charEyeScatteringMultiplier !== undefined
            ? {
                eyeScatterLight: lerpNum(
                  prev?.eyeScatterLight ?? 0,
                  cv.charEyeScatteringMultiplier,
                ),
              }
            : {}),
          ...(cv.charIgnoreSceneEnv !== undefined ? { ignoreSceneEnv: cv.charIgnoreSceneEnv } : {}),
          ...(cv.charIgnoreSceneShadow !== undefined
            ? { ignoreSceneShadow: cv.charIgnoreSceneShadow }
            : {}),
          ...(cv.charAmbientLightBaseIntensity !== undefined
            ? {
                ambientBaseIntensity: lerpNum(
                  prev?.ambientBaseIntensity ?? 0.5,
                  cv.charAmbientLightBaseIntensity,
                ),
              }
            : {}),
          ...(cv.charAmbientLightDirIntensity !== undefined
            ? {
                ambientDirIntensity: lerpNum(
                  prev?.ambientDirIntensity ?? 0,
                  cv.charAmbientLightDirIntensity,
                ),
              }
            : {}),
          ...(cv.charAmbientLightDirParam !== undefined
            ? { ambientDirParam: lerpNum(prev?.ambientDirParam ?? 0, cv.charAmbientLightDirParam) }
            : {}),
          ...(cv.charAmbientLightCustomDir
            ? {
                ambientCustomDir: [
                  lerpNum(prev?.ambientCustomDir?.[0] ?? 0, cv.charAmbientLightCustomDir[0]),
                  lerpNum(prev?.ambientCustomDir?.[1] ?? 0, cv.charAmbientLightCustomDir[1]),
                ],
              }
            : {}),
        };
      }

      if (vol.bloom && winsPriority(pri, out.bloom?.priority, Boolean(out.bloom?.active))) {
        const vb = vol.bloom;
        const prevBloom = out.bloom;
        out.bloom = {
          active: true,
          priority: pri,
          ...(vb.threshold !== undefined
            ? { threshold: lerpNum(prevBloom?.threshold ?? 0.9, vb.threshold) }
            : prevBloom?.threshold !== undefined
              ? { threshold: prevBloom.threshold }
              : {}),
          ...(vb.intensity !== undefined
            ? { intensity: lerpNum(prevBloom?.intensity ?? 0.3, vb.intensity) }
            : prevBloom?.intensity !== undefined
              ? { intensity: prevBloom.intensity }
              : {}),
          ...(vb.scatter !== undefined
            ? { scatter: lerpNum(prevBloom?.scatter ?? 0.7, vb.scatter) }
            : prevBloom?.scatter !== undefined
              ? { scatter: prevBloom.scatter }
              : {}),
          ...(vb.tint
            ? { tint: lerpV3(prevBloom?.tint ?? [1, 1, 1], vb.tint) }
            : prevBloom?.tint
              ? { tint: prevBloom.tint }
              : {}),
        };
      }

      if (
        vol.vignette &&
        winsPriority(pri, out.vignette.volumePriority, (out.vignette.volumeIntensity ?? 0) > 0)
      ) {
        const vv = vol.vignette;
        out.vignette.volumePriority = pri;
        out.vignette.volumeIntensity = lerpNum(
          out.vignette.volumeIntensity ?? 0,
          vv.intensity ?? 0,
        );
        if (vv.color) {
          out.vignette.volumeColor = lerpV3(out.vignette.volumeColor ?? [0, 0, 0], vv.color);
        }
        if (vv.smoothness !== undefined) {
          out.vignette.volumeSmoothness = lerpNum(
            out.vignette.volumeSmoothness ?? 0.2,
            vv.smoothness,
          );
        }
        if (vv.rounded !== undefined && w >= 0.5) {
          out.vignette.volumeRounded = vv.rounded;
        }
      }

      if (
        vol.colorAdjustments &&
        winsPriority(pri, out.colorAdjustments?.priority, Boolean(out.colorAdjustments?.active))
      ) {
        const vca = vol.colorAdjustments;
        const prevCa = out.colorAdjustments;
        const sat =
          vca.saturation !== undefined
            ? lerpNum(prevCa?.saturation ?? 0, vca.saturation)
            : (prevCa?.saturation ?? 0);
        const col: [number, number, number] = vca.colorFilter
          ? lerpV3(prevCa?.color ?? [1, 1, 1], vca.colorFilter)
          : prevCa?.color
            ? [prevCa.color[0], prevCa.color[1], prevCa.color[2]]
            : [1, 1, 1];
        if (
          Math.abs(sat) > 1e-4 ||
          Math.abs(col[0] - 1) > 1e-4 ||
          Math.abs(col[1] - 1) > 1e-4 ||
          Math.abs(col[2] - 1) > 1e-4
        ) {
          out.colorAdjustments = {
            active: true,
            priority: pri,
            saturation: sat,
            color: col,
          };
        }
      }

      if (
        vol.shadowsMidtonesHighlights &&
        winsPriority(
          pri,
          out.shadowsMidtonesHighlights?.priority,
          Boolean(out.shadowsMidtonesHighlights?.active),
        )
      ) {
        const smh = vol.shadowsMidtonesHighlights;
        const prevSmh = out.shadowsMidtonesHighlights;
        out.shadowsMidtonesHighlights = {
          active: true,
          priority: pri,
          shadows: smh.shadows
            ? lerpV3(prevSmh?.shadows ?? [1, 1, 1], smh.shadows)
            : (prevSmh?.shadows ?? [1, 1, 1]),
          midtones: smh.midtones
            ? lerpV3(prevSmh?.midtones ?? [1, 1, 1], smh.midtones)
            : (prevSmh?.midtones ?? [1, 1, 1]),
          highlights: smh.highlights
            ? lerpV3(prevSmh?.highlights ?? [1, 1, 1], smh.highlights)
            : (prevSmh?.highlights ?? [1, 1, 1]),
          shadowsStart:
            smh.shadowsStart !== undefined
              ? lerpNum(prevSmh?.shadowsStart ?? 0, smh.shadowsStart)
              : (prevSmh?.shadowsStart ?? 0),
          shadowsEnd:
            smh.shadowsEnd !== undefined
              ? lerpNum(prevSmh?.shadowsEnd ?? 0.3, smh.shadowsEnd)
              : (prevSmh?.shadowsEnd ?? 0.3),
          highlightsStart:
            smh.highlightsStart !== undefined
              ? lerpNum(prevSmh?.highlightsStart ?? 0.55, smh.highlightsStart)
              : (prevSmh?.highlightsStart ?? 0.55),
          highlightsEnd:
            smh.highlightsEnd !== undefined
              ? lerpNum(prevSmh?.highlightsEnd ?? 1, smh.highlightsEnd)
              : (prevSmh?.highlightsEnd ?? 1),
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
    if (!this.onStage || !this.isOverlayHeld()) return;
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
      mat4.multiply(this.systemMatrix, this.worldFrameRoot, this.frameNode);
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
    const { sceneDarks, screenEffects, lights, volumes, windMotors } = this.effect;
    const holdUntil =
      stopEmittingAt !== undefined
        ? stopEmittingAt + (this.hasAutoFade ? this.fadeOut : 0)
        : Infinity;
    if (
      (sceneDarks?.length || screenEffects?.length || lights?.length || volumes?.length) &&
      this.effectTime < holdUntil
    ) {
      return false;
    }
    const stop = this.stopsAt(stopEmittingAt);
    if ((this.lines.length > 0 || windMotors?.length) && this.effectTime < stop) return false;
    if (this.links.some((l) => l.deathRiders.length > 0)) return false;
    const emitting = this.time < this.stopsEmittingAt(stopEmittingAt);
    // A switched-off system is done once no clip can switch it on again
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

  /** Writes instances using the host's world units per authored unit, defaulting to one metre. */
  write(camera: vec3 | undefined, unit = this.worldUnitsPerMetre): void {
    const camPosWorld =
      camera ??
      (this.cameraWorld
        ? vec3.set(
            this.cameraFallbackPos,
            this.cameraWorld[12],
            this.cameraWorld[13],
            this.cameraWorld[14],
          )
        : undefined);
    const drawn = this.onStage && this.withinDistanceLod(camPosWorld);
    const alpha = this.alpha;
    const units = this.worldUnitsPerMetre;
    const cam = camera && units !== 1 ? vec3.scale(this.cameraMetre, camera, 1 / units) : camera;
    const camForward = this.cameraLens
      ? vec3.set(
          this.helperScratchEuler,
          this.cameraLens.forward[0],
          this.cameraLens.forward[1],
          this.cameraLens.forward[2],
        )
      : undefined;
    let camRight: vec3 | undefined;
    let camUp: vec3 | undefined;
    if (this.cameraWorld) {
      camRight = vec3.set(
        this.cameraRightScratch,
        this.cameraWorld[0],
        this.cameraWorld[1],
        this.cameraWorld[2],
      );
      if (vec3.length(camRight) > 1e-6) vec3.normalize(camRight, camRight);
      camUp = vec3.set(
        this.cameraUpScratch,
        this.cameraWorld[4],
        this.cameraWorld[5],
        this.cameraWorld[6],
      );
      if (vec3.length(camUp) > 1e-6) vec3.normalize(camUp, camUp);
    }
    const hasHelpers =
      this.followBoneByNode.size > 0 ||
      this.billboardByNode.size > 0 ||
      this.quadScreenFitByNode.size > 0 ||
      this.scaleByFovByNode.size > 0;
    for (const system of this.systems) {
      const { batches, trailBatch } = system;
      if (batches.length === 0 && !trailBatch) continue;
      let shown: boolean;
      if (hasHelpers) {
        shown = this.placeNodeWorld(
          system.node,
          this.frameRoot,
          this.cameraWorld,
          this.systemMatrix,
        );
      } else {
        shown = !this.pose || this.nodeToRoot(system.node, this.frameNode);
      }
      // A disabled renderer hides the particles; its system simulates on
      const sysDef = this.effect.systems[system.index];
      const enabled = this.enabledAt(system.node, sysDef.renderer.enabled !== false);
      if (!drawn || !shown || !enabled) {
        for (const batch of batches) batch.count = 0;
        if (trailBatch) trailBatch.count = 0;
        continue;
      }
      const nodeMatrix = this.pose ? this.frameNode : system.nodeEnd;
      if (!hasHelpers) {
        mat4.multiply(this.systemMatrix, this.frameRoot, nodeMatrix);
      }
      let writeMatrix = this.systemMatrix;
      if (system.simulation.custom && sysDef.customSimulationSpaceNode !== undefined) {
        const customNode = sysDef.customSimulationSpaceNode;
        if (hasHelpers) {
          this.placeNodeWorld(
            customNode,
            this.frameRoot,
            this.cameraWorld,
            this.customWriteScratch,
          );
        } else {
          this.rawNodeToRoot(customNode, this.customWriteScratch);
          mat4.multiply(this.customWriteScratch, this.frameRoot, this.customWriteScratch);
        }
        writeMatrix = this.customWriteScratch;
      }
      let localScale: [number, number, number];
      if (this.pose) {
        this.pose.nodeScale(system.node, this.helperScratchScale);
        localScale = [
          this.helperScratchScale[0],
          this.helperScratchScale[1],
          this.helperScratchScale[2],
        ];
      } else {
        const restScale = this.effect.nodes[system.node]?.scale ?? [1, 1, 1];
        localScale = [restScale[0], restScale[1], restScale[2]];
      }
      const simulation = system.simulation;
      const instances = simulation.write({
        matrix: writeMatrix,
        localScale,
        remainder: this.remainder,
        camera: cam,
        unit: unit / units,
        cameraForward: camForward,
        cameraRight: camRight,
        cameraUp: camUp,
      });
      // The clips' material curves on the system's renderer reach both its materials
      const override = this.materialAt(system.node);
      if (batches.length > 0) {
        if (units !== 1) scaleParticleInstances(instances, simulation.count, units);
        const effAlpha =
          alpha < 1 && this.resources.fadeAlpha
            ? this.resources.fadeAlpha(alpha, batches[0].material)
            : alpha;
        fade(instances, simulation.count, effAlpha, [PARTICLE_INSTANCE.color]);
      }
      if (hasHelpers) {
        this.placeNodeWorld(system.node, this.worldFrameRoot, this.cameraWorld, this.systemMatrix);
      } else {
        mat4.multiply(this.systemMatrix, this.worldFrameRoot, nodeMatrix);
      }
      const flip = sysDef.renderer.flip;
      const oddFlip =
        flip[0] !== 0 ||
        flip[1] !== 0 ||
        flip[2] !== 0 ||
        mat3.determinant(mat3.fromMat4(this.linearScratch, this.systemMatrix)) < 0;

      if (system.meshBatches && system.meshPartitionBuffers && system.meshPartitionCounts) {
        simulation.partitionInstancesByMesh(
          system.meshPartitionBuffers,
          system.meshPartitionCounts,
        );
        for (let mIdx = 0; mIdx < system.meshBatches.length; mIdx++) {
          const mCount = system.meshPartitionCounts[mIdx];
          const mInstances =
            mCount > 0
              ? system.meshPartitionBuffers[mIdx].subarray(0, mCount * PARTICLE_INSTANCE_FLOATS)
              : EMPTY_INSTANCES;
          for (const batch of system.meshBatches[mIdx]) {
            batch.override = override;
            batch.instances = mInstances;
            batch.count = mCount;
            batch.hasOddFlip = oddFlip;
            this.place(batch, simulation, units);
          }
        }
      } else {
        for (const batch of batches) {
          batch.override = override;
          batch.instances = instances;
          batch.count = simulation.count;
          batch.hasOddFlip = oddFlip;
          this.place(batch, simulation, units);
        }
      }
      if (trailBatch) {
        trailBatch.override = override;
        trailBatch.instances = simulation.trailInstances!;
        trailBatch.count = simulation.trailCount;
        if (units !== 1) scaleTrailSegments(trailBatch.instances, trailBatch.count, units);
        const trailAlpha =
          alpha < 1 && this.resources.fadeAlpha
            ? this.resources.fadeAlpha(alpha, trailBatch.material)
            : alpha;
        fade(trailBatch.instances, trailBatch.count, trailAlpha, [
          TRAIL_SEGMENT.startColor,
          TRAIL_SEGMENT.endColor,
        ]);
        this.place(trailBatch, simulation, units);
      }
    }
    this.writeTrails(alpha, units, hasHelpers, drawn);
    this.writeLines(alpha, units, hasHelpers, drawn);
  }

  private writeTrails(alpha: number, units: number, hasHelpers: boolean, drawn: boolean): void {
    for (const trail of this.trails) {
      const { batch, simulation } = trail;
      const shown = hasHelpers
        ? this.placeNodeWorld(trail.node, this.frameRoot, this.cameraWorld, this.systemMatrix)
        : this.nodeToRoot(trail.node, this.frameNode);
      const enabled = this.enabledAt(trail.node, simulation.def.enabled !== false);
      if (!drawn || !shown || !enabled) {
        batch.count = 0;
        continue;
      }
      if (!hasHelpers) {
        mat4.multiply(this.systemMatrix, this.frameRoot, this.frameNode);
      }
      batch.override = this.materialAt(trail.node);
      batch.instances = simulation.write(this.effectTime, this.systemMatrix);
      batch.count = simulation.count;
      if (units !== 1) scaleTrailSegments(batch.instances, batch.count, units);
      const trailAlpha =
        alpha < 1 && this.resources.fadeAlpha
          ? this.resources.fadeAlpha(alpha, batch.material)
          : alpha;
      fade(batch.instances, batch.count, trailAlpha, [
        TRAIL_SEGMENT.startColor,
        TRAIL_SEGMENT.endColor,
      ]);
      batch.center[0] = simulation.head[0] * units;
      batch.center[1] = simulation.head[1] * units;
      batch.center[2] = simulation.head[2] * units;
    }
  }

  private writeLines(alpha: number, units: number, hasHelpers: boolean, drawn: boolean): void {
    for (const line of this.lines) {
      const { batch, simulation } = line;
      const shown = hasHelpers
        ? this.placeNodeWorld(line.node, this.frameRoot, this.cameraWorld, this.systemMatrix)
        : this.nodeToRoot(line.node, this.frameNode);
      let enabled = this.enabledAt(line.node, simulation.def.enabled !== false);
      if (line.keysLine && this.pose) {
        this.pose.at(this.effectTime, this.stop);
        this.pose.lineAt(line.node, simulation.keys);
        if (!Number.isNaN(simulation.keys.enabled)) enabled = simulation.keys.enabled !== 0;
      } else {
        simulation.keys.widthMultiplier = Number.NaN;
        simulation.keys.enabled = Number.NaN;
      }
      if (!drawn || !shown || !enabled) {
        batch.count = 0;
        continue;
      }
      if (!hasHelpers) {
        mat4.multiply(this.systemMatrix, this.frameRoot, this.frameNode);
      }
      batch.override = this.materialAt(line.node);
      batch.instances = simulation.write(this.systemMatrix);
      batch.count = simulation.count;
      if (units !== 1) scaleTrailSegments(batch.instances, batch.count, units);
      const lineAlpha =
        alpha < 1 && this.resources.fadeAlpha
          ? this.resources.fadeAlpha(alpha, batch.material)
          : alpha;
      fade(batch.instances, batch.count, lineAlpha, [
        TRAIL_SEGMENT.startColor,
        TRAIL_SEGMENT.endColor,
      ]);
      batch.center[0] = simulation.center[0] * units;
      batch.center[1] = simulation.center[1] * units;
      batch.center[2] = simulation.center[2] * units;
      if (hasHelpers) {
        this.placeNodeWorld(line.node, this.worldFrameRoot, this.cameraWorld, batch.worldMatrix);
      } else {
        mat4.multiply(batch.worldMatrix, this.worldFrameRoot, this.frameNode);
      }
    }
  }

  private place(batch: ParticleBatch, simulation: ParticleSystemSimulation, units: number): void {
    batch.center[0] = simulation.center[0] * units;
    batch.center[1] = simulation.center[1] * units;
    batch.center[2] = simulation.center[2] * units;
    mat4.copy(batch.worldMatrix, this.systemMatrix);
  }
}

// Left-multiplies an affine matrix by diag(s, s, s, 1): scales both its axes and translation
function scaleAffine(out: mat4, src: mat4, s: number): void {
  if (s === 1) {
    if (out !== src) mat4.copy(out, src);
    return;
  }
  out[0] = src[0] * s;
  out[1] = src[1] * s;
  out[2] = src[2] * s;
  out[3] = 0;
  out[4] = src[4] * s;
  out[5] = src[5] * s;
  out[6] = src[6] * s;
  out[7] = 0;
  out[8] = src[8] * s;
  out[9] = src[9] * s;
  out[10] = src[10] * s;
  out[11] = 0;
  out[12] = src[12] * s;
  out[13] = src[13] * s;
  out[14] = src[14] * s;
  out[15] = 1;
}

// Converts metre-space particle instances (position, size, velocity) to engine world units
function scaleParticleInstances(instances: Float32Array, count: number, units: number): void {
  const F = PARTICLE_INSTANCE_FLOATS;
  const I = PARTICLE_INSTANCE;
  for (let i = 0; i < count; i++) {
    const o = i * F;
    instances[o + I.position] *= units;
    instances[o + I.position + 1] *= units;
    instances[o + I.position + 2] *= units;
    instances[o + I.size] *= units;
    instances[o + I.size + 1] *= units;
    instances[o + I.size + 2] *= units;
    instances[o + I.velocity] *= units;
    instances[o + I.velocity + 1] *= units;
    instances[o + I.velocity + 2] *= units;
  }
}

// Converts metre-space trail segments (endpoints and widths; anchor at width+2 is dimensionless)
function scaleTrailSegments(instances: Float32Array, count: number, units: number): void {
  const F = PARTICLE_INSTANCE_FLOATS;
  const S = TRAIL_SEGMENT;
  for (let i = 0; i < count; i++) {
    const o = i * F;
    instances[o + S.start] *= units;
    instances[o + S.start + 1] *= units;
    instances[o + S.start + 2] *= units;
    instances[o + S.end] *= units;
    instances[o + S.end + 1] *= units;
    instances[o + S.end + 2] *= units;
    instances[o + S.width] *= units;
    instances[o + S.width + 1] *= units;
  }
}

// Scales the alpha of each record's colors at `colors` by `alpha`
function fade(instances: Float32Array, count: number, alpha: number, colors: number[]): void {
  if (alpha >= 1) return;
  for (let i = 0; i < count; i++) {
    for (const c of colors) instances[i * PARTICLE_INSTANCE_FLOATS + c + 3] *= alpha;
  }
}

// Post-process priority rule: highest priority wins, and on a tie the newer component wins
// on equal priority the later/newest active component wins. When neither candidate carries an
// authored priority, falls back to higher intensity.
function winsPriority(
  candPri: number | undefined,
  curPri: number | undefined,
  curActive: boolean,
  candIntensity?: number,
  curIntensity?: number,
): boolean {
  if (!curActive) return true;
  if (candPri !== undefined || curPri !== undefined) {
    const cp = candPri ?? 0;
    const ep = curPri ?? 0;
    return cp >= ep;
  }
  return (candIntensity ?? 1) > (curIntensity ?? 0);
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
