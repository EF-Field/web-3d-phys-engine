import { mat4, quat, vec3, type ReadonlyVec3 } from 'gl-matrix';
import { lookRotation } from '@animation/camera/pose';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { EntityRenderVfxComponent } from '../../components/rendering/EntityRenderVfxComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import type { CameraControlConfig } from '../../components/rendering/camera/CameraControlTypes';
import {
  type PlayingSkillCamera,
  SkillCameraComponent,
  type SkillCameraTrack,
} from '../../components/rendering/camera/SkillCameraComponent';
import { MeshRenderComponent } from '../../components/rendering/render/MeshRenderComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';

const FORWARD: ReadonlyVec3 = [0, 0, 1];
const UP: ReadonlyVec3 = [0, 1, 0];
const MIN_WORLD_TIME_SCALE = 1e-4;
const IMPULSE_BASE_HZ = 12;
const IMPULSE_DISPLACEMENT_SCALE = 0.15;

// A camera's pose: where it is, and its rotation (looking along local +Z, +Y up)
interface CameraPose {
  position: vec3;
  rotation: quat;
  fov: number;
}

// What the skill camera changed on the camera entity, given back when it hands the view back
interface TakeOver {
  host: string;
  fov: number;
}

interface ActiveImpulse {
  entityId: string;
  elapsed: number;
  duration: number;
  amplitude: number;
  frequency: number;
  radius: number;
  scale: number;
  origin: vec3;
  seed: number;
}

interface ActiveTimeScale {
  entityId: string;
  cast: number;
  elapsed: number;
  duration: number;
  scale: number;
  scope: 'host' | 'world';
  affectSelf: boolean;
}

interface HostSpeedOriginal {
  animSpeed?: number;
  vfxTimeScale?: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

const smoothstep01 = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

/**
 * Skill cameras (SkillCameraComponent) of the character a follow camera follows, each
 * AnimatedCameraAction played as its data asks: when the cast reaches the action, the clip takes
 * the view, sampled at its own play time (not the cast's: the clip runs on when the cast is cut
 * short) in the frame of the character's root, which the camera rides as the action follows it (the
 * camera parented under the follow node, updated after the animation). At the action's duration the
 * level camera is turned as the action inherits and the view goes back to it — cut, or blended in
 * by smoothstep over the ease-out (the BattleSkillCameraEaseInOut → any blend), the clip's last
 * pose held in the character's frame. Only the character the camera follows plays its skill camera:
 * a skill camera belongs to the main character alone.
 *
 * Runs after FollowCameraSystem, over the follow camera's pose of this frame. It places the view
 * on every frame, but the take-over is part of the skill's playback: its clip and blend run on
 * the world's time, and hold while the world's time is stopped.
 */
export class SkillCameraSystem extends System {
  private readonly takeOvers = new Map<string, TakeOver>();
  private readonly hiddenActors = new Map<string, boolean>();
  private readonly hostSpeedOriginals = new Map<string, HostSpeedOriginal>();
  private readonly activeTimeScales: ActiveTimeScale[] = [];
  private readonly activeImpulses: ActiveImpulse[] = [];
  private baseWorldTimeScale: number | undefined;
  private hidingRendererEffects = false;
  private impulseSequence = 0;

  private readonly frame = mat4.create();
  private readonly hostWorldScratch = mat4.create();
  private readonly animated: CameraPose = {
    position: vec3.create(),
    rotation: quat.create(),
    fov: 0,
  };
  private readonly level: CameraPose = { position: vec3.create(), rotation: quat.create(), fov: 0 };
  private readonly vector = vec3.create();
  private readonly other = vec3.create();
  private readonly shakeRight = vec3.create();
  private readonly shakeUp = vec3.create();
  private readonly sampled = quat.create();
  private readonly turn = quat.create();

  constructor() {
    super('SkillCameraSystem', SystemPriorities.SKILL_CAMERA, 'render', {
      clock: 'presentation',
    });
  }

  /** Whether an active skill camera take-over currently requests hiding all entity render VFX. */
  isHidingRendererEffects(): boolean {
    return this.hidingRendererEffects;
  }

  update(frameTime: number): void {
    const deltaTime = this.world.simulationStep(frameTime);
    // Respect the user's global playback speed while still bypassing skill-induced world dilation.
    const unscaledStep = this.world.isTimeStopped()
      ? 0
      : frameTime * (this.baseWorldTimeScale ?? this.world.getTimeScale());

    this.updateCastActions(deltaTime, unscaledStep);

    let anyHideEffects = false;
    const cameras = this.world.getEntitiesWithComponents([
      CameraControlComponent,
      Camera3DComponent,
      Transform3DComponent,
      ActiveCameraTag,
    ]);

    for (const entity of cameras) {
      const control = entity.getComponent<CameraControlComponent>(
        CameraControlComponent.componentName,
      );
      const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      const config = control.getFollowConfig();
      const state = control.getFollowState();
      const following = control.getMode() === 'follow' && config && state;
      const host = following && config.target ? this.world.getEntityById(config.target) : undefined;
      const held = this.takeOvers.get(entity.id);
      if (held && held.host !== host?.id) {
        // Another character followed ends the take-over; a camera that stops following (the
        // free camera of a stopped world) only hands the view back, and the take-over goes on
        // where it was when it follows again
        const left = this.world.getEntityById(held.host)?.tryGetComponent(SkillCameraComponent);
        if (left) {
          left.hideAllRendererEffect = false;
          if (host) left.playing = undefined;
        }
        this.giveBack(entity.id, camera, held);
      }
      if (!host || !state || !config) continue;
      const skills = host.tryGetComponent(SkillCameraComponent);
      const cast = host.tryGetComponent(SkillCastComponent);
      if (!skills || !cast) continue;
      if (!this.hostFrame(host, skills, this.frame)) continue;

      if (cast.skill !== undefined) {
        (skills.bySkill.get(cast.skill) ?? []).forEach((action, index) => {
          if (skills.started.has(index) || action.start > cast.elapsed) return;
          skills.started.add(index);
          const actionDelta = action.affectedByTimeScale ? deltaTime : unscaledStep;
          skills.playing = {
            action,
            // Ran into this frame by the time the cast is at; the clip's clock adds the frame
            time: Math.max(0, cast.elapsed - action.start - actionDelta),
            startFrame: new Float32Array(this.frame),
            previousYaw: state.yaw,
            previousPitch: state.pitch,
            previousDistance: state.distance,
            blend: undefined,
          };
        });
      }

      const playing = skills.playing;
      if (playing && !this.takeOvers.has(entity.id)) {
        this.takeOvers.set(entity.id, { host: host.id, fov: camera.fov });
      }
      const takeOver = this.takeOvers.get(entity.id);
      if (!playing || !takeOver) {
        skills.hideAllRendererEffect = false;
        continue;
      }
      const { action } = playing;
      const cameraDelta = action.affectedByTimeScale ? deltaTime : unscaledStep;
      if (playing.blend === undefined) {
        playing.time = Math.min(action.duration, playing.time + cameraDelta);
        if (playing.time >= action.duration) {
          this.animatedPose(playing, this.frame, takeOver.fov, this.animated);
          state.yaw = this.inheritedYaw(playing, this.animated.rotation, this.frame);
          state.pitch = this.inheritedPitch(playing, this.animated.rotation, config);
          state.distance = this.inheritedDistance(playing, this.animated.position, host, config);
          playing.blend = 0;
        }
      } else {
        playing.blend += cameraDelta;
      }
      if (playing.blend !== undefined && playing.blend >= action.easeOut) {
        skills.playing = undefined;
        skills.hideAllRendererEffect = false;
        if (action.easeOut <= 0 && playing.blend === 0) {
          // Hold the final inherited animated pose through this frame since FollowCameraSystem
          // already ran earlier this frame using the pre-skill follow angles.
          this.animatedPose(playing, this.frame, takeOver.fov, this.animated);
          this.animated.fov = takeOver.fov;
          this.apply(
            entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName),
            camera,
            this.animated,
          );
        }
        this.giveBack(entity.id, camera, takeOver);
        continue;
      }

      const hideEffects = Boolean(action.hideAllRendererEffect);
      skills.hideAllRendererEffect = hideEffects;
      if (hideEffects) anyHideEffects = true;

      this.animatedPose(playing, this.frame, takeOver.fov, this.animated);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const pose = this.animated;
      const easeIn = Math.min(Math.max(action.easeIn ?? 0, 0), action.duration);
      if (playing.blend !== undefined && action.easeOut > 0) {
        // The follow camera's pose this frame, blended in
        this.readFollowPose(transform, camera, takeOver.fov, this.level);
        const w = smoothstep01(playing.blend / action.easeOut);
        vec3.lerp(pose.position, pose.position, this.level.position, w);
        quat.slerp(pose.rotation, pose.rotation, this.level.rotation, w);
        pose.fov += (this.level.fov - pose.fov) * w;
      } else if (playing.blend === undefined && easeIn > 0 && playing.time < easeIn) {
        this.readFollowPose(transform, camera, takeOver.fov, this.level);
        const w = smoothstep01(playing.time / easeIn);
        vec3.lerp(pose.position, this.level.position, pose.position, w);
        quat.slerp(pose.rotation, this.level.rotation, pose.rotation, w);
        pose.fov = this.level.fov + (pose.fov - this.level.fov) * w;
      }
      this.apply(transform, camera, pose);
    }

    this.hidingRendererEffects = anyHideEffects;

    if (this.activeImpulses.length > 0) {
      this.applyImpulses(cameras, deltaTime);
    }
  }

  private updateCastActions(deltaTime: number, unscaledStep: number): void {
    const hosts = this.world.getEntitiesWithComponents([SkillCameraComponent, SkillCastComponent]);
    const activeVisibilityHosts = new Set<string>();

    for (const host of hosts) {
      const skills = host.getComponent<SkillCameraComponent>(SkillCameraComponent.componentName);
      const cast = host.getComponent<SkillCastComponent>(SkillCastComponent.componentName);
      if (cast.cast !== skills.cast) {
        skills.cast = cast.cast;
        skills.started = new Set();
        skills.startedImpulses = new Set();
        skills.startedTimeScales = new Set();
      }

      if (skills.actorVisibilities.size > 0 || this.hiddenActors.has(host.id)) {
        const windows = cast.skill !== undefined ? skills.actorVisibilities.get(cast.skill) : undefined;
        let activeWindow: { visible: boolean } | undefined;
        if (windows) {
          for (const window of windows) {
            if (cast.elapsed >= window.start && cast.elapsed < window.end && !cast.skipped(window.start)) {
              activeWindow = window;
            }
          }
        }
        const render = host.tryGetComponent(MeshRenderComponent);
        if (activeWindow && render) {
          activeVisibilityHosts.add(host.id);
          if (!this.hiddenActors.has(host.id)) {
            this.hiddenActors.set(host.id, render.visible);
          }
          render.visible = activeWindow.visible;
        }
      }

      if (cast.skill === undefined) continue;

      if (skills.impulses.size > 0) {
        const impulses = skills.impulses.get(cast.skill);
        if (impulses) {
          const hostWorld = host.tryGetComponent(Transform3DComponent)?.getWorldMatrix(this.hostWorldScratch);
          impulses.forEach((impulse, index) => {
            if (skills.startedImpulses.has(index) || impulse.start > cast.elapsed) return;
            skills.startedImpulses.add(index);
            if (cast.skipped(impulse.start) || impulse.duration <= 0 || impulse.amplitude === 0) {
              return;
            }
            const origin = vec3.fromValues(impulse.offset[0], impulse.offset[1], impulse.offset[2]);
            if (hostWorld) vec3.transformMat4(origin, origin, hostWorld);
            const scale = hostWorld ? Math.hypot(hostWorld[0], hostWorld[1], hostWorld[2]) || 1 : 1;
            this.activeImpulses.push({
              entityId: host.id,
              elapsed: Math.max(0, cast.elapsed - impulse.start - deltaTime),
              duration: impulse.duration,
              amplitude: impulse.amplitude,
              frequency: impulse.frequency,
              radius: impulse.radius,
              scale,
              origin,
              seed: (this.impulseSequence++ * 1.6180339887) % (Math.PI * 2),
            });
          });
        }
      }

      if (skills.timeScales.size > 0) {
        const timeScales = skills.timeScales.get(cast.skill);
        if (timeScales) {
          timeScales.forEach((action, index) => {
            if (skills.startedTimeScales.has(index) || action.start > cast.elapsed) return;
            skills.startedTimeScales.add(index);
            const duration = action.end - action.start;
            if (cast.skipped(action.start) || duration <= 0) return;
            this.activeTimeScales.push({
              entityId: host.id,
              cast: cast.cast,
              elapsed: Math.max(0, cast.elapsed - action.start),
              duration,
              scale: Math.max(action.timeScale, 0),
              scope: action.scope,
              affectSelf: action.affectSelf ?? true,
            });
          });
        }
      }
    }

    // Restore actor visibility for hosts whose window ended, cast stopped, or component left
    for (const [entityId, originalVisible] of this.hiddenActors) {
      if (activeVisibilityHosts.has(entityId)) continue;
      const render = this.world.getEntityById(entityId)?.tryGetComponent(MeshRenderComponent);
      if (render) render.visible = originalVisible;
      this.hiddenActors.delete(entityId);
    }

    if (
      this.activeTimeScales.length > 0 ||
      this.baseWorldTimeScale !== undefined ||
      this.hostSpeedOriginals.size > 0
    ) {
      this.updateTimeScales(unscaledStep);
    }
  }

  private updateTimeScales(unscaledStep: number): void {
    let worldScale = 1;
    let hasWorldScale = false;
    const hostScales = new Map<string, number>();
    const unscaledWorldCasters = new Set<string>();

    for (let i = this.activeTimeScales.length - 1; i >= 0; i--) {
      const entry = this.activeTimeScales[i];
      entry.elapsed += unscaledStep;
      const entity = this.world.getEntityById(entry.entityId);
      const cast = entity?.tryGetComponent(SkillCastComponent);
      const skills = entity?.tryGetComponent(SkillCameraComponent);
      if (!entity || !cast || !skills || cast.skill === undefined || cast.cast !== entry.cast || entry.elapsed >= entry.duration) {
        this.activeTimeScales.splice(i, 1);
        continue;
      }
      if (entry.scope === 'world') {
        hasWorldScale = true;
        worldScale *= entry.scale;
        if (!entry.affectSelf) unscaledWorldCasters.add(entry.entityId);
      } else {
        hostScales.set(entry.entityId, (hostScales.get(entry.entityId) ?? 1) * entry.scale);
      }
    }

    const effectiveWorldScale = hasWorldScale ? Math.max(worldScale, MIN_WORLD_TIME_SCALE) : 1;
    if (hasWorldScale) {
      if (this.baseWorldTimeScale === undefined) {
        this.baseWorldTimeScale = this.world.getTimeScale();
      }
      this.world.setTimeScale(Math.max(this.baseWorldTimeScale * effectiveWorldScale, MIN_WORLD_TIME_SCALE));
    } else if (this.baseWorldTimeScale !== undefined) {
      this.world.setTimeScale(this.baseWorldTimeScale);
      this.baseWorldTimeScale = undefined;
    }

    // Compensate casters that keep real-time speed during world-slowing UltimateTimeActions.
    for (const entityId of unscaledWorldCasters) {
      hostScales.set(entityId, (hostScales.get(entityId) ?? 1) / effectiveWorldScale);
    }

    for (const [entityId, scale] of hostScales) {
      const entity = this.world.getEntityById(entityId);
      if (!entity) continue;
      const anim = entity.tryGetComponent(AnimGraphComponent);
      const vfx = entity.tryGetComponent(EntityRenderVfxComponent);
      let orig = this.hostSpeedOriginals.get(entityId);
      if (!orig) {
        orig = { animSpeed: anim?.speed, vfxTimeScale: vfx?.timeScale };
        this.hostSpeedOriginals.set(entityId, orig);
      } else {
        if (orig.animSpeed === undefined && anim) orig.animSpeed = anim.speed;
        if (orig.vfxTimeScale === undefined && vfx) orig.vfxTimeScale = vfx.timeScale;
      }
      if (anim && orig.animSpeed !== undefined) anim.speed = orig.animSpeed * scale;
      if (vfx && orig.vfxTimeScale !== undefined) vfx.timeScale = orig.vfxTimeScale * scale;
    }

    for (const [entityId, orig] of this.hostSpeedOriginals) {
      if (hostScales.has(entityId)) continue;
      const entity = this.world.getEntityById(entityId);
      if (entity) {
        const anim = entity.tryGetComponent(AnimGraphComponent);
        const vfx = entity.tryGetComponent(EntityRenderVfxComponent);
        if (anim && orig.animSpeed !== undefined) anim.speed = orig.animSpeed;
        if (vfx && orig.vfxTimeScale !== undefined) vfx.timeScale = orig.vfxTimeScale;
      }
      this.hostSpeedOriginals.delete(entityId);
    }
  }

  private applyImpulses(cameras: readonly Entity[], deltaTime: number): void {
    for (let i = this.activeImpulses.length - 1; i >= 0; i--) {
      const impulse = this.activeImpulses[i];
      impulse.elapsed += deltaTime;
      if (impulse.elapsed >= impulse.duration) {
        this.activeImpulses.splice(i, 1);
      }
    }
    if (this.activeImpulses.length === 0) return;

    for (const entity of cameras) {
      const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const pos = transform.getPosition();
      const target = camera.getTarget();
      const up = camera.getUp();
      vec3.set(this.vector, target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]);
      if (vec3.length(this.vector) < 1e-6) continue;
      vec3.normalize(this.vector, this.vector);
      vec3.cross(this.shakeRight, this.vector, [up[0], up[1], up[2]]);
      if (vec3.length(this.shakeRight) < 1e-6) continue;
      vec3.normalize(this.shakeRight, this.shakeRight);
      vec3.cross(this.shakeUp, this.shakeRight, this.vector);

      let offsetX = 0;
      let offsetY = 0;
      for (const impulse of this.activeImpulses) {
        const radius = impulse.radius * impulse.scale;
        const dist = vec3.distance([pos[0], pos[1], pos[2]], impulse.origin);
        const atten = radius > 0 ? Math.max(0, 1 - dist / radius) : 1;
        if (atten <= 0) continue;
        const t = clamp(impulse.elapsed / impulse.duration, 0, 1);
        const decay = (1 - t) * (1 - t);
        const omega = 2 * Math.PI * (impulse.frequency > 0 ? impulse.frequency : 1) * IMPULSE_BASE_HZ;
        const mag = IMPULSE_DISPLACEMENT_SCALE * impulse.amplitude * decay * atten * impulse.scale;
        offsetX += Math.sin(omega * impulse.elapsed + impulse.seed) * mag;
        offsetY += Math.cos(omega * impulse.elapsed * 1.37 + impulse.seed * 1.7) * mag * 0.75;
      }

      if (offsetX === 0 && offsetY === 0) continue;
      const dx = this.shakeRight[0] * offsetX + this.shakeUp[0] * offsetY;
      const dy = this.shakeRight[1] * offsetX + this.shakeUp[1] * offsetY;
      const dz = this.shakeRight[2] * offsetX + this.shakeUp[2] * offsetY;
      transform.setPosition([pos[0] + dx, pos[1] + dy, pos[2] + dz]);
      camera.setTarget([target[0] + dx * 0.6, target[1] + dy * 0.6, target[2] + dz * 0.6]);
    }
  }

  private readFollowPose(
    transform: Transform3DComponent,
    camera: Camera3DComponent,
    fov: number,
    out: CameraPose,
  ): void {
    const position = transform.getPosition();
    vec3.set(out.position, position[0], position[1], position[2]);
    const target = camera.getTarget();
    vec3.subtract(this.vector, [target[0], target[1], target[2]], out.position);
    lookRotation(out.rotation, this.vector, UP);
    out.fov = fov;
  }

  // The frame the host's tracks are authored in, this frame; false before the host's first pose
  private hostFrame(host: Entity, skills: SkillCameraComponent, out: mat4): boolean {
    const transform = host.tryGetComponent(Transform3DComponent);
    if (!transform) return false;
    const skeleton = host.tryGetComponent(SkeletonComponent);
    if (skeleton && !skeleton.worldMatrices) return false;
    transform.getWorldMatrix(out);
    if (skeleton?.worldMatrices) {
      const { node } = skills.mount;
      mat4.multiply(out, out, skeleton.worldMatrices.subarray(node * 16, node * 16 + 16));
    }
    return !!mat4.multiply(out, out, skills.mount.local);
  }

  // The track at the playing time, in world space: on the host's frame as the action follows it
  private animatedPose(
    playing: PlayingSkillCamera,
    current: mat4,
    baseFov: number,
    out: CameraPose,
  ): void {
    const { action } = playing;
    const { followPosition, followRotation } = action;
    const at = (followRotation ? current : playing.startFrame) as mat4;
    const origin = (followPosition ? current : playing.startFrame) as mat4;
    sampleTrack(action.track, playing.time, this.vector, this.sampled, out);
    out.fov = out.fov || baseFov;
    // The point through the rotation and scale of one frame, placed at the other's origin
    vec3.transformMat4(this.other, this.vector, at);
    out.position[0] = this.other[0] - at[12] + origin[12];
    out.position[1] = this.other[1] - at[13] + origin[13];
    out.position[2] = this.other[2] - at[14] + origin[14];
    mat4.getRotation(this.turn, at);
    quat.multiply(out.rotation, this.turn, this.sampled);
    quat.normalize(out.rotation, out.rotation);
  }

  // The follow camera's yaw after the take-over (the action's horizontal inherit)
  private inheritedYaw(playing: PlayingSkillCamera, rotation: quat, frame: mat4): number {
    const { yaw } = playing.action;
    switch (yaw.kind) {
      case 'previous':
        return playing.previousYaw;
      case 'animated':
        vec3.transformQuat(this.vector, FORWARD, rotation);
        return Math.atan2(-this.vector[0], -this.vector[2]);
      case 'custom':
        mat4.getRotation(this.turn, frame);
        vec3.transformQuat(this.vector, FORWARD, this.turn);
        // A clockwise Unity angle turns the other way in the engine's mirrored frame
        return Math.atan2(-this.vector[0], -this.vector[2]) - (yaw.degrees * Math.PI) / 180;
    }
  }

  // The follow camera's pitch after the take-over (the action's vertical inherit)
  private inheritedPitch(
    playing: PlayingSkillCamera,
    rotation: quat,
    config: NonNullable<CameraControlConfig['follow']>,
  ): number {
    const pitch = playing.action.pitch ?? { kind: 'previous' };
    switch (pitch.kind) {
      case 'previous':
        return playing.previousPitch;
      case 'animated': {
        vec3.transformQuat(this.vector, FORWARD, rotation);
        // FollowCameraSystem positions camera above target by +sin(pitch), so forward.y = -sin(pitch).
        return clamp(Math.asin(clamp(-this.vector[1], -1, 1)), config.minPitch, config.maxPitch);
      }
      case 'custom': {
        const t = clamp(pitch.value, 0, 1);
        return config.minPitch + t * (config.maxPitch - config.minPitch);
      }
    }
  }

  // The follow camera's distance after the take-over (the action's zoom scale inherit)
  private inheritedDistance(
    playing: PlayingSkillCamera,
    animatedPosition: vec3,
    host: Entity,
    config: NonNullable<CameraControlConfig['follow']>,
  ): number {
    const zoom = playing.action.zoom ?? { kind: 'previous' };
    switch (zoom.kind) {
      case 'previous':
        return playing.previousDistance;
      case 'animated': {
        const hostTransform = host.tryGetComponent(Transform3DComponent);
        if (!hostTransform) return playing.previousDistance;
        // Keep `this.frame` intact for the subsequent `animatedPose` evaluation on the first easeOut frame.
        const hostWorld = hostTransform.getWorldMatrix(this.hostWorldScratch);
        vec3.transformMat4(this.other, config.offset, hostWorld);
        const scaleX = Math.max(Math.abs(hostTransform.scale[0]), 1e-4);
        return clamp(
          vec3.distance(animatedPosition, this.other) / scaleX,
          config.minDistance,
          config.maxDistance,
        );
      }
      case 'custom':
        return clamp(config.distance * zoom.scale, config.minDistance, config.maxDistance);
    }
  }

  private apply(transform: Transform3DComponent, camera: Camera3DComponent, pose: CameraPose) {
    const { position, rotation } = pose;
    transform.setPosition([position[0], position[1], position[2]]);
    vec3.transformQuat(this.vector, FORWARD, rotation);
    camera.setTarget([
      position[0] + this.vector[0],
      position[1] + this.vector[1],
      position[2] + this.vector[2],
    ]);
    vec3.transformQuat(this.vector, UP, rotation);
    camera.setUp([this.vector[0], this.vector[1], this.vector[2]]);
    camera.fov = pose.fov;
  }

  private giveBack(cameraId: string, camera: Camera3DComponent, takeOver: TakeOver): void {
    camera.fov = takeOver.fov;
    camera.setUp([UP[0], UP[1], UP[2]]);
    this.takeOvers.delete(cameraId);
  }
}

// The track's pose at `time`, between its frames; fov 0 where the clip has no lens curve
function sampleTrack(
  track: SkillCameraTrack,
  time: number,
  position: vec3,
  rotation: quat,
  out: CameraPose,
): void {
  const last = track.frameCount - 1;
  const f = Math.min(Math.max(time * track.sampleRate, 0), last);
  const i = Math.floor(f);
  const j = Math.min(i + 1, last);
  const t = f - i;
  for (let k = 0; k < 3; k++) {
    const a = track.position[i * 3 + k];
    position[k] = a + (track.position[j * 3 + k] - a) * t;
  }
  const r = track.rotation;
  const a = quat.fromValues(r[i * 4], r[i * 4 + 1], r[i * 4 + 2], r[i * 4 + 3]);
  const b = quat.fromValues(r[j * 4], r[j * 4 + 1], r[j * 4 + 2], r[j * 4 + 3]);
  quat.slerp(rotation, a, b, t);
  out.fov = track.fov ? track.fov[i] + (track.fov[j] - track.fov[i]) * t : 0;
}
