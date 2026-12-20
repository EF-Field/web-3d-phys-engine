import { mat3, mat4, quat, vec3, type ReadonlyMat4, type ReadonlyVec3 } from 'gl-matrix';
import { lookRotation as viewRotation } from '@animation/camera/pose';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import {
  ENTITY_ROOT_HELPER,
  EntityRenderVfxComponent,
} from '../../components/rendering/EntityRenderVfxComponent';
import { ParticleEffectComponent } from '../../components/rendering/ParticleEffectComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import {
  type LoadedSkillEffect,
  type SkillEffectAction,
  type SkillEffectFrame,
  type SkillEffectPlacement,
  SkillEffectsComponent,
  type SpawnedSkillEffect,
} from '../../components/rendering/SkillEffectsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { carriedWeaponFrame } from '../combat/carriedWeapon';
import {
  playRendererVfx,
  rendererVfxNow,
  stopRendererVfx,
} from '../rendering/entityVfx/effectCalls';
import { addEffectEntity } from './effectEntity';

const FORWARD: ReadonlyVec3 = [0, 0, 1];
const UP: ReadonlyVec3 = [0, 1, 0];
// The pose of a host with no skeleton: its root alone, node 0
const ROOT_POSE = new Float32Array(mat4.create());

// The host as the frame's placements read it
interface HostFrame {
  host: Entity;
  world: ReadonlyMat4;
  // Posed model matrices, 16 per node
  pose: Float32Array;
  // World units per host model unit
  unit: number;
  // World height of the ground the host stands on
  groundY: number;
}

/**
 * Plays the effects of the skill a host casts (SkillCastComponent) by its skill timeline's
 * EffectActions: an action's effect spawns when the cast reaches the action's start, placed on its
 * mount; when the cast reaches the action's end, or the cast ends or is replaced before that, the
 * action ends — the effect lets go of what the action asks it to, and is removed if the action
 * releases it or ended within its interrupt time, otherwise it plays out on its own.
 *
 * An effect runs on its own clock from its spawn and outlives the cast. While it follows its mount
 * the system places it every frame from the host's composed pose; what it does not follow stays
 * where the effect was put.
 *
 * An effect placed on the camera ('camera' frame) stands in the active camera's view as the
 * camera systems placed it this frame.
 *
 * An effect on the host plays its entity render VFX on the host's renderers from its start
 * (EntityRenderVfxComponent, the root helper) and stops them when it is gone; a weapon effect's
 * are the weapon's to wear, which is not done.
 *
 * Runs after the pose is composed and the cameras are placed, before the particles are simulated.
 */
export class SkillEffectSystem extends System {
  private readonly frame = mat4.create();
  private readonly view = mat4.create();
  private readonly point = vec3.create();
  private readonly vector = vec3.create();
  private readonly along = vec3.create();
  private readonly forward = mat4.create();
  private readonly rotation = quat.create();
  private readonly look = quat.create();
  private readonly scaling = vec3.create();

  constructor() {
    super('SkillEffectSystem', SystemPriorities.SKILL_EFFECTS, 'render');
  }

  update(deltaTime: number): void {
    this.placeView();
    for (const host of this.world.getEntitiesWithComponents([
      SkillEffectsComponent,
      SkillCastComponent,
      Transform3DComponent,
    ])) {
      const effects = host.getComponent<SkillEffectsComponent>(SkillEffectsComponent.componentName);
      const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      const skeleton = host.tryGetComponent(SkeletonComponent);
      const vfx = host.tryGetComponent(EntityRenderVfxComponent);
      // The pose places the effects: nothing spawns before the host's first one. A host with no
      // skeleton is its root alone.
      if (skeleton && !skeleton.worldMatrices) continue;
      const world = host
        .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .getWorldMatrix(mat4.create());
      const at: HostFrame = {
        host,
        world,
        pose: skeleton?.worldMatrices ?? ROOT_POSE,
        unit: Math.hypot(world[0], world[1], world[2]),
        groundY: host.tryGetComponent(CharacterMovementComponent)?.ground?.[1] ?? world[13],
      };

      effects.spawned = effects.spawned.filter((spawned) => {
        if (this.effectOf(spawned) !== undefined) return true;
        // Gone with its entity before an end of its own (a looping effect, removed from
        // outside): what it had the host wear stops with it. One that ran out leaves its
        // stop where its end is.
        const stops = vfx?.timeline.some((e) => e.owner === spawned.entity && e.kind === 'stop');
        if (vfx && !stops) stopRendererVfx(vfx, spawned.entity, rendererVfxNow(this.world, vfx));
        return false;
      });
      if (cast.cast !== effects.cast || (cast.skill === undefined && effects.skill !== undefined)) {
        this.endHeld(effects, vfx);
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
          const loaded = effects.effects.get(action.effect);
          // Ran into this frame by the time the cast is at; the free clock adds the frame
          const ran = cast.elapsed - action.start - deltaTime;
          if (!loaded) return;
          const spawned = this.spawn(at, action, loaded, ran);
          effects.spawned.push(spawned);
          if (vfx && action.wornBy === 'host') {
            const from = rendererVfxNow(this.world, vfx) - (cast.elapsed - action.start);
            playRendererVfx(vfx, spawned.entity, ENTITY_ROOT_HELPER, loaded.effect, from);
          }
        });
        for (const spawned of effects.spawned) {
          if (!spawned.ended && cast.elapsed >= spawned.action.end) {
            this.end(spawned, spawned.action.end - spawned.action.start, vfx);
          }
        }
      }
      for (const spawned of effects.spawned) this.follow(at, spawned);
    }
  }

  // Ends the actions still held, at the time the cast had reached
  private endHeld(effects: SkillEffectsComponent, vfx: EntityRenderVfxComponent | undefined): void {
    for (const spawned of effects.spawned) {
      if (spawned.ended) continue;
      const { start, end } = spawned.action;
      this.end(spawned, Math.min(effects.elapsed, end) - start, vfx);
    }
  }

  // The EffectAction's end, `ran` seconds after the action started
  private end(
    spawned: SpawnedSkillEffect,
    ran: number,
    vfx: EntityRenderVfxComponent | undefined,
  ): void {
    const { release } = spawned.action;
    spawned.ended = true;
    if (release.unpackPosition) spawned.followsMount = false;
    if (release.unpackRotation) spawned.followsRotationMount = false;
    if (release.byAction || (release.interruptTime > 0 && ran <= release.interruptTime)) {
      const entity = this.world.getEntityById(spawned.entity);
      if (entity) this.world.removeEntity(entity);
      if (vfx) stopRendererVfx(vfx, spawned.entity, rendererVfxNow(this.world, vfx));
    }
  }

  private spawn(
    at: HostFrame,
    action: SkillEffectAction,
    loaded: LoadedSkillEffect,
    ran: number,
  ): SpawnedSkillEffect {
    const { placement } = action;
    this.pointOf(at, placement, this.point);
    this.rotationOf(at, placement, this.rotation);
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
    return {
      entity,
      action,
      ended: false,
      followsMount: placement.follow,
      followsRotationMount: placement.rotation === 'rotationMount',
    };
  }

  // Per frame: what the effect still follows, placed from this frame's pose
  private follow(at: HostFrame, spawned: SpawnedSkillEffect): void {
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
    this.mountFrame(at, placement.mount, this.frame);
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
    else this.forwardOf(at, placement.offsetAlong.of, out);
    if (placement.offsetReversed) vec3.negate(out, out);
    return out;
  }

  private rotationOf(at: HostFrame, placement: SkillEffectPlacement, out: quat): quat {
    switch (placement.rotation) {
      case 'mount':
        return mat4.getRotation(out, this.mountFrame(at, placement.mount, this.frame));
      case 'rotationMount':
        mat4.getRotation(out, this.mountFrame(at, placement.rotationMount, this.frame));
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
        this.forwardOf(at, placement.rotationMount, out);
        break;
      case 'world':
        vec3.copy(out, FORWARD);
        break;
      case 'none':
        vec3.zero(out);
        break;
    }
    if (placement.directionReversed) vec3.negate(out, out);
    return out;
  }

  private forwardOf(at: HostFrame, mount: SkillEffectFrame, out: vec3): vec3 {
    const frame = this.mountFrame(at, mount, this.forward);
    return vec3.normalize(out, vec3.set(out, frame[8], frame[9], frame[10]));
  }

  // World matrix of a mount: host world × posed node × local, or the camera's view frame
  private mountFrame(at: HostFrame, mount: SkillEffectFrame, out: mat4): mat4 {
    if (mount === 'camera') return mat4.copy(out, this.view);
    if ('weapon' in mount) {
      return (
        carriedWeaponFrame(this.world, at.host, mount.weapon, mount.point, out) ??
        mat4.copy(out, at.world)
      );
    }
    const node = at.pose.subarray(mount.node * 16, mount.node * 16 + 16);
    mat4.multiply(out, at.world, node);
    return mat4.multiply(out, out, mount.local);
  }

  // The active camera's view frame: at its position, looking along +Z at its target, +Y up
  private placeView(): void {
    const [camera] = this.world.getEntitiesWithComponents([
      ActiveCameraTag,
      Camera3DComponent,
      Transform3DComponent,
    ]);
    if (!camera) {
      mat4.identity(this.view);
      return;
    }
    const lens = camera.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const position = camera
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getPosition();
    const target = lens.getTarget();
    const up = lens.getUp();
    vec3.set(this.point, target[0] - position[0], target[1] - position[1], target[2] - position[2]);
    viewRotation(this.rotation, this.point, [up[0], up[1], up[2]]);
    mat4.fromRotationTranslation(this.view, this.rotation, [position[0], position[1], position[2]]);
  }

  private effectOf(spawned: SpawnedSkillEffect): ParticleEffectComponent | undefined {
    return this.world.getEntityById(spawned.entity)?.tryGetComponent(ParticleEffectComponent);
  }
}

const lookAxes = mat3.create();
const lookX = vec3.create();
const lookY = vec3.create();
const lookZ = vec3.create();

/**
 * Unity's Quaternion.LookRotation(forward, up) in the engine's frame (the mirror through x
 * maps Unity's look onto the same construction): +z along `forward`, +x along up × forward.
 */
export function lookRotation(out: quat, forward: ReadonlyVec3): quat {
  vec3.normalize(lookZ, forward);
  vec3.cross(lookX, UP, lookZ);
  if (vec3.squaredLength(lookX) < 1e-12) return quat.rotationTo(out, FORWARD, lookZ);
  vec3.normalize(lookX, lookX);
  vec3.cross(lookY, lookZ, lookX);
  mat3.set(
    lookAxes,
    lookX[0],
    lookX[1],
    lookX[2],
    lookY[0],
    lookY[1],
    lookY[2],
    lookZ[0],
    lookZ[1],
    lookZ[2],
  );
  return quat.normalize(out, quat.fromMat3(out, lookAxes));
}
