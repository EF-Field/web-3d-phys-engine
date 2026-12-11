import { clipTagged } from '@animation/clip/tags';
import { lookRotation } from '@animation/camera/pose';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { mat4, quat, vec3, type ReadonlyMat4, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { SkillSpawnsComponent } from '../../components/combat/SkillSpawnsComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
  stopRendererVfx,
} from '../../components/rendering/EntityRenderVfxComponent';
import { ParameterToggleComponent } from '../../components/rendering/ParameterToggleComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import {
  type LoadedSkillEffect,
  type SkillEffectAction,
  type SkillEffectMount,
  type SkillEffectMountRef,
  type SkillEffectPlacement,
  SkillEffectsComponent,
  type SpawnedSkillEffect,
} from '../../components/rendering/SkillEffectsComponent';
import { SocketComponent } from '../../components/rendering/SocketComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { readActiveCameraFrame } from '../rendering/cameraFrame';
import { freeClockTime } from '../rendering/freeClock';
import { effectEnd } from '../rendering/particles/ParticleEffectSimulation';
import { addEffectEntity } from './effectEntity';
import { resolveGLTFModel } from './skeletonModel';
import { placeOnSocket } from './socketPlacement';

const FORWARD: ReadonlyVec3 = [0, 0, 1];
// Nominal forward target distance (metres) when solo previewing without a target entity or aim
const DEFAULT_TARGET_DISTANCE = 4;
const SKILL_VFX_OWNER_PREFIX = 'skill:';
// The pose of a host with no skeleton: its root alone, node 0
const ROOT_POSE = new Float32Array(mat4.create());
const IDENTITY_MAT4 = mat4.create();

// The host as the frame's placements read it
interface HostFrame {
  host: Entity;
  effects: SkillEffectsComponent;
  world: ReadonlyMat4;
  // Posed model matrices, 16 per node
  pose: Float32Array;
  // World units per host model unit
  unit: number;
  // World height of the ground the host stands on
  groundY: number;
  // Host's EntityRenderVfxComponent and its clock time this frame (when present)
  vfx: EntityRenderVfxComponent | undefined;
  vfxClockNow: number;
}

/**
 * Plays the effects of the skill a host casts (SkillCastComponent) by its skill timeline's
 * EffectActions: an action's effect spawns when the cast reaches the action's start, placed on its
 * mount (host bone, equipped/world weapon node, active camera, or target); when the cast reaches the
 * action's end, or the cast ends or is replaced before that, the action ends — the effect lets go
 * of what the action asks it to, and soft-stops (`stopEmitting()` / entity VFX stop) if the action
 * releases it or ended within its interrupt time, otherwise it plays out on its own.
 *
 * An effect runs on its own clock from its spawn and outlives the cast. While it follows its mount
 * the system places it every frame from the host's composed pose; what it does not follow stays
 * where the effect was put.
 *
 * Runs after the pose is composed, before the particles are simulated.
 */
export class SkillEffectSystem extends System {
  private readonly frame = mat4.create();
  private readonly rotFrame = mat4.create();
  private readonly point = vec3.create();
  private readonly vector = vec3.create();
  private readonly along = vec3.create();
  private readonly forward = mat4.create();
  private readonly rotation = quat.create();
  private readonly look = quat.create();
  private readonly scaling = vec3.create();
  private readonly camPos = vec3.create();
  private readonly viewScratch = mat4.create();
  private readonly camRawWorld = mat4.create();
  private readonly camUnityWorld = mat4.create();
  private readonly weaponWorld = mat4.create();
  private readonly weaponPlaced = mat4.create();
  private readonly targetScratch = vec3.create();
  private readonly targetQuat = quat.create();
  private hasCamera = false;

  constructor() {
    super('SkillEffectSystem', SystemPriorities.SKILL_EFFECTS, 'render');
  }

  update(deltaTime: number): void {
    const hosts = this.world.getEntitiesWithComponents([
      SkillEffectsComponent,
      SkillCastComponent,
      Transform3DComponent,
    ]);
    if (hosts.length === 0) return;

    this.hasCamera = readActiveCameraFrame(
      this.world,
      this.camPos,
      this.viewScratch,
      this.camRawWorld,
    );
    if (this.hasCamera) {
      // WebGPU cameraWorld has +Z pointing toward the viewer (-forward) and +X pointing right.
      // Unity-authored camera VFX expect +Z forward and X-mirrored (+X camera-left), matching
      // a 180-degree rotation around camera +Y.
      const src = this.camRawWorld;
      const dst = this.camUnityWorld;
      dst[0] = -src[0];
      dst[1] = -src[1];
      dst[2] = -src[2];
      dst[3] = 0;
      dst[4] = src[4];
      dst[5] = src[5];
      dst[6] = src[6];
      dst[7] = 0;
      dst[8] = -src[8];
      dst[9] = -src[9];
      dst[10] = -src[10];
      dst[11] = 0;
      dst[12] = src[12];
      dst[13] = src[13];
      dst[14] = src[14];
      dst[15] = 1;
    }

    for (const host of hosts) {
      const effects = host.getComponent<SkillEffectsComponent>(SkillEffectsComponent.componentName);
      const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      const skeleton = host.tryGetComponent(SkeletonComponent);
      // The pose places the effects: nothing spawns before the host's first one. A host with no
      // skeleton is its root alone.
      if (skeleton && !skeleton.worldMatrices) continue;
      const world = host
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(mat4.create());
      const vfx = host.tryGetComponent(EntityRenderVfxComponent);
      const vfxClockNow = vfx ? this.syncVfxClock(host, effects, vfx, deltaTime) : 0;
      const at: HostFrame = {
        host,
        effects,
        world,
        pose: skeleton?.worldMatrices ?? ROOT_POSE,
        unit: Math.hypot(world[0], world[1], world[2]),
        groundY: host.tryGetComponent(CharacterMovementComponent)?.ground?.[1] ?? world[13],
        vfx,
        vfxClockNow,
      };

      effects.spawned = effects.spawned.filter((spawned) =>
        spawned.isEntityVfx ? !spawned.ended : this.effectOf(spawned) !== undefined,
      );
      if (cast.cast !== effects.cast || (cast.skill === undefined && effects.skill !== undefined)) {
        this.endHeld(at, effects);
        effects.cast = cast.cast;
        effects.skill = cast.skill;
        effects.elapsed = 0;
        effects.started = new Set();
      }
      if (effects.skill !== undefined) {
        effects.elapsed = cast.elapsed;
        const actions = effects.bySkill.get(effects.skill) ?? [];
        actions.forEach((action, index) => {
          if (effects.started.has(index) || action.start > cast.elapsed) return;
          effects.started.add(index);
          // A jump passed over it: it never plays
          if (cast.skipped(action.start)) return;
          if (action.kind === 'entityVfx') {
            effects.spawned.push(this.spawnEntityVfx(at, effects, cast, action));
            return;
          }
          const loaded = effects.effects.get(action.effect);
          // Ran into this frame by the time the cast is at; the free clock adds the frame
          const ran = cast.elapsed - action.start - deltaTime;
          if (loaded) effects.spawned.push(this.spawn(at, effects, cast, action, loaded, ran));
        });
        for (const spawned of effects.spawned) {
          if (!spawned.ended && cast.elapsed >= spawned.action.end) {
            this.end(at, spawned, spawned.action.end - spawned.action.start);
          }
        }
      }
      for (const spawned of effects.spawned) {
        if (!spawned.isEntityVfx) this.follow(at, spawned);
      }
    }
  }

  // Computes the host's EntityRenderVfxComponent clock time for this frame and rebases skill-owned
  // timeline entries if a clip-clock transition jumped backwards mid-effect.
  private syncVfxClock(
    host: Entity,
    effects: SkillEffectsComponent,
    vfx: EntityRenderVfxComponent,
    deltaTime: number,
  ): number {
    let clockNow: number;
    if (vfx.clock.kind === 'free') {
      clockNow = freeClockTime(vfx.clock.paused, vfx.elapsed, deltaTime * vfx.timeScale);
    } else {
      const clipHost = this.world.getEntityById(vfx.clock.host) ?? host;
      clockNow = clipHost.tryGetComponent(AnimGraphComponent)?.current?.elapsed ?? vfx.time;
      if (effects.lastVfxClock !== undefined && clockNow < effects.lastVfxClock) {
        const shift = clockNow - (effects.lastVfxClock + deltaTime);
        vfx.timeline = vfx.timeline.map((event) =>
          event.owner.startsWith(SKILL_VFX_OWNER_PREFIX)
            ? { ...event, at: event.at + shift }
            : event,
        );
      }
    }
    effects.lastVfxClock = clockNow;
    return clockNow;
  }

  // Ends the actions still held, at the time the cast had reached
  private endHeld(at: HostFrame, effects: SkillEffectsComponent): void {
    for (const spawned of effects.spawned) {
      if (spawned.ended) continue;
      const { start, end } = spawned.action;
      this.end(at, spawned, Math.min(effects.elapsed, end) - start);
    }
  }

  // The EffectAction's end, `ran` seconds after the action started
  private end(at: HostFrame, spawned: SpawnedSkillEffect, ran: number): void {
    const { release } = spawned.action;
    spawned.ended = true;
    if (release.unpackPosition) spawned.followsMount = false;
    if (release.unpackRotation) spawned.followsRotationMount = false;
    if (release.byAction || (release.interruptTime > 0 && ran <= release.interruptTime)) {
      if (!spawned.isEntityVfx) {
        const fx = this.world
          .getEntityById(spawned.entity)
          ?.tryGetComponent(ParticleEffectComponent);
        // Soft-stop so EffectAnimation.end & autoFade.fadeOut play out before removeWhenFinished removes it
        if (fx) fx.stopEmitting();
      }
      if (spawned.vfxOwner && at.vfx) {
        stopRendererVfx(at.vfx, spawned.vfxOwner, at.vfxClockNow);
      }
    }
  }

  private spawnEntityVfx(
    at: HostFrame,
    effects: SkillEffectsComponent,
    cast: SkillCastComponent,
    action: Extract<SkillEffectAction, { kind: 'entityVfx' }>,
  ): SpawnedSkillEffect {
    const owner = `${SKILL_VFX_OWNER_PREFIX}${++effects.nextVfxOwner}`;
    // Non-self entityVfx actions (e.g. enemy/spawned-model hides/highlights) must not run on the caster
    if (!action.target && at.vfx && at.vfx.effects.has(action.effect)) {
      const playAt = Math.max(0, at.vfxClockNow - Math.max(0, cast.elapsed - action.start));
      at.vfx.timeline.push({
        kind: 'play',
        name: action.effect,
        at: playAt,
        helper: ENTITY_ROOT_HELPER,
        force: false,
        owner,
      });
    }
    return {
      entity: '',
      action,
      ended: false,
      followsMount: false,
      followsRotationMount: false,
      isEntityVfx: true,
      vfxOwner: owner,
    };
  }

  private spawn(
    at: HostFrame,
    effects: SkillEffectsComponent,
    cast: SkillCastComponent,
    action: Extract<SkillEffectAction, { kind?: 'prefab' }>,
    loaded: LoadedSkillEffect,
    ran: number,
  ): SpawnedSkillEffect {
    const { placement } = action;
    this.pointOf(at, placement, this.point);
    this.rotationOf(at, placement, this.rotation);
    // Camera tracks run in hostWorld space (scaled by at.unit), and ParticleEffectSimulation divides
    // parentMatrix by worldUnitsPerMetre, so camera-mounted effects must use at.unit like host mounts.
    vec3.scale(this.scaling, placement.scale, at.unit);
    const parentMatrix = new Float32Array(16);
    mat4.fromRotationTranslationScale(parentMatrix, this.rotation, this.point, this.scaling);
    const entity = addEffectEntity(this.world, {
      label: `${at.host.getLabel() || at.host.id}/${action.effect}`,
      parentMatrix,
      visibilityParent: at.host.id,
      effect: {
        effect: loaded.effect,
        resources: loaded.resources,
        clock: { kind: 'free' },
        removeWhenFinished: true,
      },
    });
    const fx = this.world
      .getEntityById(entity)!
      .getComponent<ParticleEffectComponent>(ParticleEffectComponent.componentName);
    fx.elapsed = ran;

    let vfxOwner: string | undefined;
    if (at.vfx && loaded.effect.entityVfx.length > 0) {
      vfxOwner = `${SKILL_VFX_OWNER_PREFIX}${++effects.nextVfxOwner}`;
      const baseAt = Math.max(0, at.vfxClockNow - Math.max(0, cast.elapsed - action.start));
      const start = baseAt + Math.max(0, loaded.effect.logic?.delay ?? 0);
      const end = effectEnd(loaded.effect);
      for (const name of loaded.effect.entityVfx) {
        if (!at.vfx.effects.has(name)) continue;
        at.vfx.timeline.push({
          kind: 'play',
          name,
          at: start,
          helper: ENTITY_ROOT_HELPER,
          force: false,
          owner: vfxOwner,
        });
        if (Number.isFinite(end)) {
          at.vfx.timeline.push({
            kind: 'stop',
            name,
            at: baseAt + end,
            helper: ENTITY_ROOT_HELPER,
            force: false,
            owner: vfxOwner,
          });
        }
      }
    }

    return {
      entity,
      action,
      ended: false,
      followsMount: placement.follow,
      followsRotationMount: placement.rotation === 'rotationMount',
      vfxOwner,
    };
  }

  // Per frame: what the effect still follows, placed from this frame's pose
  private follow(at: HostFrame, spawned: SpawnedSkillEffect): void {
    if (spawned.action.kind === 'entityVfx') return;
    const entity = this.world.getEntityById(spawned.entity);
    const fx = entity?.tryGetComponent(ParticleEffectComponent);
    const parent = entity?.tryGetComponent(Transform3DComponent)?.parentMatrix;
    if (!fx || !parent) return;
    const { placement } = spawned.action;
    if (
      spawned.followsMount &&
      placement.unpackPointAfter > 0 &&
      fx.elapsed > placement.unpackPointAfter
    ) {
      spawned.followsMount = false;
    }
    if (
      spawned.followsRotationMount &&
      placement.unpackRotationAfter > 0 &&
      fx.elapsed > placement.unpackRotationAfter
    ) {
      spawned.followsRotationMount = false;
    }
    // The mount's own rotation is followed with its point (the follow target), the rotation
    // mount's on its own (the follow rotation target)
    const followsRotation =
      placement.rotation === 'mount'
        ? spawned.followsMount
        : placement.rotation === 'rotationMount' && spawned.followsRotationMount;
    if (!spawned.followsMount && !followsRotation) return;
    mat4.getTranslation(this.point, parent);
    mat4.getRotation(this.rotation, parent);
    mat4.getScaling(this.scaling, parent);
    if (spawned.followsMount) this.pointOf(at, placement, this.point);
    if (followsRotation) this.rotationOf(at, placement, this.rotation);
    mat4.fromRotationTranslationScale(parent, this.rotation, this.point, this.scaling);
  }

  // The effect root's world point, at spawn and on every frame it follows
  private pointOf(at: HostFrame, placement: SkillEffectPlacement, out: vec3): vec3 {
    this.mountFrame(at, placement.mount, placement.mountRef, this.frame);
    mat4.getTranslation(out, this.frame);
    vec3.scale(this.vector, placement.offset, at.unit);
    if (placement.follow) {
      mat4.getRotation(this.look, this.frame);
    } else {
      const along = this.offsetAlong(at, placement, this.along);
      if (vec3.squaredLength(along) > 0) lookRotation(this.look, along);
      else this.spawnRotation(at, placement, this.look);
    }
    vec3.transformQuat(this.vector, this.vector, this.look);
    vec3.add(out, out, this.vector);
    if (placement.grounded) out[1] = at.groundY;
    return out;
  }

  // The direction the placement's offset is measured along
  private offsetAlong(at: HostFrame, placement: SkillEffectPlacement, out: vec3): vec3 {
    if (placement.offsetAlong.kind === 'direction') this.direction(at, placement, out);
    else this.forwardOf(at, placement.offsetAlong.of, undefined, out);
    if (placement.offsetReversed) vec3.negate(out, out);
    return out;
  }

  private rotationOf(at: HostFrame, placement: SkillEffectPlacement, out: quat): quat {
    switch (placement.rotation) {
      case 'mount':
        return mat4.getRotation(
          out,
          this.mountFrame(at, placement.mount, placement.mountRef, this.frame),
        );
      case 'rotationMount':
        mat4.getRotation(
          out,
          this.mountFrame(at, placement.rotationMount, placement.rotationMountRef, this.frame),
        );
        return quat.multiply(out, out, placement.selfRotation);
      case 'spawn':
        return this.spawnRotation(at, placement, out);
    }
  }

  // The look along the direction, then the effect's own rotation
  private spawnRotation(at: HostFrame, placement: SkillEffectPlacement, out: quat): quat {
    const direction = this.direction(at, placement, vec3.create());
    if (vec3.squaredLength(direction) > 0) lookRotation(out, direction);
    else quat.identity(out);
    return quat.multiply(out, out, placement.selfRotation);
  }

  // The direction an effect faces, by the placement's direction kind
  private direction(at: HostFrame, placement: SkillEffectPlacement, out: vec3): vec3 {
    switch (placement.direction) {
      case 'rotationMount':
        this.forwardOf(at, placement.rotationMount, placement.rotationMountRef, out);
        break;
      case 'world':
        vec3.copy(out, FORWARD);
        break;
      case 'none':
        vec3.zero(out);
        break;
      case 'camera':
        if (this.hasCamera) {
          vec3.set(out, -this.camRawWorld[8], -this.camRawWorld[9], -this.camRawWorld[10]);
          vec3.normalize(out, out);
        } else {
          vec3.copy(out, FORWARD);
        }
        break;
      case 'target':
        if (placement.mountRef?.kind === 'target') {
          this.forwardOf(at, placement.mount, placement.mountRef, out);
        } else {
          vec3.copy(out, FORWARD);
        }
        break;
      case 'sourceToTarget':
      case 'targetToSource': {
        this.resolveTargetPoint(at, placement.mountRef, this.targetScratch);
        vec3.set(out, at.world[12], at.world[13], at.world[14]);
        if (placement.direction === 'sourceToTarget') {
          vec3.subtract(out, this.targetScratch, out);
        } else {
          vec3.subtract(out, out, this.targetScratch);
        }
        if (vec3.squaredLength(out) > 1e-8) {
          vec3.normalize(out, out);
        } else {
          vec3.set(out, at.world[8], at.world[9], at.world[10]);
          vec3.normalize(out, out);
          if (placement.direction === 'targetToSource') vec3.negate(out, out);
        }
        break;
      }
    }
    if (placement.directionReversed) vec3.negate(out, out);
    return out;
  }

  private forwardOf(
    at: HostFrame,
    mount: SkillEffectMount,
    ref: SkillEffectMountRef | undefined,
    out: vec3,
  ): vec3 {
    const frame = this.mountFrame(at, mount, ref, this.forward);
    return vec3.normalize(out, vec3.set(out, frame[8], frame[9], frame[10]));
  }

  // World matrix of a mount: host world × posed node × local, or runtime-resolved camera / weapon / target
  private mountFrame(
    at: HostFrame,
    mount: SkillEffectMount,
    ref: SkillEffectMountRef | undefined,
    out: mat4,
  ): mat4 {
    if (ref) {
      if (ref.kind === 'camera') {
        if (this.hasCamera) return mat4.copy(out, this.camUnityWorld);
        return this.hostMountFrame(at, ref.fallback, out);
      }
      if (ref.kind === 'weapon') {
        return this.weaponMountFrame(at, ref, out);
      }
      return this.targetMountFrame(at, ref, out);
    }
    return this.hostMountFrame(at, mount, out);
  }

  private hostMountFrame(at: HostFrame, mount: SkillEffectMount, out: mat4): mat4 {
    const node = at.pose.subarray(mount.node * 16, mount.node * 16 + 16);
    mat4.multiply(out, at.world, node);
    return mat4.multiply(out, out, mount.local);
  }

  private weaponMountFrame(
    at: HostFrame,
    ref: Extract<SkillEffectMountRef, { kind: 'weapon' }>,
    out: mat4,
  ): mat4 {
    const weaponEntity = this.findWeaponEntity(at, ref.weaponIndex);
    if (!weaponEntity) return this.hostMountFrame(at, ref.fallback, out);
    if (!this.computeWeaponWorld(at, weaponEntity, this.weaponWorld)) {
      return this.hostMountFrame(at, ref.fallback, out);
    }
    const model = resolveGLTFModel(weaponEntity);
    const nodeIndex = resolveWeaponNodeIndex(model, ref.mountPoint);
    if (nodeIndex !== undefined) {
      const weaponPose = weaponEntity.tryGetComponent(SkeletonComponent)?.worldMatrices;
      if (weaponPose && nodeIndex * 16 + 16 <= weaponPose.length) {
        return mat4.multiply(
          out,
          this.weaponWorld,
          weaponPose.subarray(nodeIndex * 16, nodeIndex * 16 + 16),
        );
      }
      if (model?.nodes && composeStaticNodeMatrix(model, nodeIndex, this.rotFrame)) {
        return mat4.multiply(out, this.weaponWorld, this.rotFrame);
      }
    }
    return mat4.copy(out, this.weaponWorld);
  }

  private findWeaponEntity(at: HostFrame, weaponIndex: number): Entity | undefined {
    const registeredId = at.effects.weapons.get(weaponIndex);
    if (registeredId) {
      const entity = this.world.getEntityById(registeredId);
      if (entity) return entity;
    }
    // Fallback for equipped weapon slots (0, 1) if swapped after attachHGRPSkillVfx
    if (weaponIndex === 0 || weaponIndex === 1) {
      const equipped = this.world
        .getEntitiesWithComponents([SocketComponent, ParameterToggleComponent])
        .filter((e) => e.getComponent<SocketComponent>(SocketComponent.componentName).host === at.host.id);
      if (equipped[weaponIndex]) return equipped[weaponIndex];
    }
    return undefined;
  }

  // Evaluate socketed weapon world matrix directly from host's current frame so it stays in sync
  // before SocketSystem runs later in the frame.
  private computeWeaponWorld(at: HostFrame, weaponEntity: Entity, out: mat4): boolean {
    const socket = weaponEntity.tryGetComponent(SocketComponent);
    if (socket && socket.host === at.host.id) {
      const clip = socket.byClip.length
        ? at.host.tryGetComponent(AnimGraphComponent)?.current?.clip
        : undefined;
      const alternative = clip && socket.byClip.find((entry) => clipTagged(clip, entry.tags));
      const slot = alternative ?? socket;
      const node =
        slot.node !== undefined && slot.node * 16 + 16 <= at.pose.length
          ? at.pose.subarray(slot.node * 16, slot.node * 16 + 16)
          : IDENTITY_MAT4;
      placeOnSocket(this.weaponPlaced, node, slot.local, socket.follow);
      mat4.multiply(out, at.world, this.weaponPlaced);
      return true;
    }
    const transform = weaponEntity.tryGetComponent(Transform3DComponent);
    if (!transform) return false;
    transform.getWorldMatrix(out);
    return true;
  }

  private resolveTargetPoint(
    at: HostFrame,
    ref: SkillEffectMountRef | undefined,
    out: vec3,
  ): void {
    if (ref?.kind === 'target') {
      this.targetMountFrame(at, ref, this.rotFrame);
      vec3.set(out, this.rotFrame[12], this.rotFrame[13], this.rotFrame[14]);
      return;
    }
    if (at.effects.targetEntity) {
      const target = this.world.getEntityById(at.effects.targetEntity);
      const tf = target?.tryGetComponent(Transform3DComponent);
      if (tf) {
        tf.getWorldMatrix(this.rotFrame);
        vec3.set(out, this.rotFrame[12], this.rotFrame[13], this.rotFrame[14]);
        return;
      }
    }
    const spawns = at.host.tryGetComponent(SkillSpawnsComponent);
    const point = at.effects.targetPoint ?? spawns?.target;
    if (point) {
      vec3.copy(out, point);
      return;
    }
    vec3.set(out, 0, 0, DEFAULT_TARGET_DISTANCE);
    vec3.transformMat4(out, out, at.world);
  }

  private targetMountFrame(
    at: HostFrame,
    ref: Extract<SkillEffectMountRef, { kind: 'target' }>,
    out: mat4,
  ): mat4 {
    const spawns = at.host.tryGetComponent(SkillSpawnsComponent);
    let resolved = false;
    let hasEntityRotation = false;
    if (ref.anchor === 'host') {
      mat4.copy(out, at.world);
      resolved = true;
      hasEntityRotation = true;
    } else if (typeof ref.anchor === 'object') {
      const first = spawns?.context.get(ref.anchor.context)?.[0];
      if (first) {
        if ('point' in first) {
          mat4.fromTranslation(out, first.point);
          resolved = true;
        } else {
          const target = this.world.getEntityById(first.entity);
          const tf = target?.tryGetComponent(Transform3DComponent);
          if (tf) {
            tf.getWorldMatrix(out);
            resolved = true;
            hasEntityRotation = true;
          }
        }
      }
    }
    if (!resolved && at.effects.targetEntity) {
      const target = this.world.getEntityById(at.effects.targetEntity);
      const tf = target?.tryGetComponent(Transform3DComponent);
      if (tf) {
        tf.getWorldMatrix(out);
        resolved = true;
        hasEntityRotation = true;
      }
    }
    if (!resolved) {
      const point = at.effects.targetPoint ?? spawns?.target;
      if (point) {
        mat4.fromTranslation(out, point);
        resolved = true;
      }
    }
    if (!resolved) {
      vec3.set(this.targetScratch, 0, 0, DEFAULT_TARGET_DISTANCE);
      vec3.transformMat4(this.targetScratch, this.targetScratch, at.world);
      mat4.fromTranslation(out, this.targetScratch);
    }
    if (ref.finderOffset) {
      vec3.scale(this.targetScratch, ref.finderOffset, at.unit);
      mat4.getRotation(this.targetQuat, hasEntityRotation ? out : at.world);
      vec3.transformQuat(this.targetScratch, this.targetScratch, this.targetQuat);
      out[12] += this.targetScratch[0];
      out[13] += this.targetScratch[1];
      out[14] += this.targetScratch[2];
    }
    if (ref.grounded) out[13] = at.groundY;
    return out;
  }

  private effectOf(spawned: SpawnedSkillEffect): ParticleEffectComponent | undefined {
    return this.world.getEntityById(spawned.entity)?.tryGetComponent(ParticleEffectComponent);
  }
}

/**
 * Resolves a WeaponMountPoint enum value (`0` = Root, `1` = Muzzle, `100..115` = Custom0..Custom15)
 * to a node index on a weapon's GLTFModel, falling back gracefully to `Root` or the model's root node.
 */
function resolveWeaponNodeIndex(
  model: GLTFModel | undefined,
  mountPoint: number,
): number | undefined {
  const nodes = model?.nodes;
  if (!nodes || nodes.length === 0) return undefined;
  const candidates = [`mp${mountPoint}`];
  if (mountPoint === 0) candidates.push('Root');
  else if (mountPoint === 1) candidates.push('Muzzle', 'Root');
  else if (mountPoint >= 100) candidates.push(`Custom${mountPoint - 100}`, 'Root');
  else candidates.push('Root');

  for (const target of candidates) {
    const lower = target.toLowerCase();
    const found = nodes.findIndex((n) => n.name?.toLowerCase() === lower);
    if (found >= 0) return found;
  }
  return model.roots?.[0] ?? 0;
}

// Composes a static node's model matrix when the weapon entity carries no SkeletonComponent pose
function composeStaticNodeMatrix(model: GLTFModel, targetNode: number, out: mat4): boolean {
  const nodes = model.nodes;
  if (!nodes || targetNode < 0 || targetNode >= nodes.length) return false;
  const parents = new Int32Array(nodes.length).fill(-1);
  for (let i = 0; i < nodes.length; i++) {
    for (const child of nodes[i].children ?? []) parents[child] = i;
  }
  const chain: number[] = [];
  for (let cur = targetNode; cur >= 0; cur = parents[cur]) chain.push(cur);
  mat4.identity(out);
  const local = mat4.create();
  for (let k = chain.length - 1; k >= 0; k--) {
    const node = nodes[chain[k]];
    mat4.fromRotationTranslationScale(
      local,
      node.rotation as ReadonlyQuat,
      node.translation as ReadonlyVec3,
      node.scale as ReadonlyVec3,
    );
    mat4.multiply(out, out, local);
  }
  return true;
}

export { lookRotation };
