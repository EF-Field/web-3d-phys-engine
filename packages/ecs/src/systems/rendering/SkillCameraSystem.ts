import { mat4, quat, vec3, type ReadonlyVec3 } from 'gl-matrix';
import { lookRotation } from '@animation/camera/pose';
import { SkillCastComponent } from '../../components/combat/SkillCastComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import {
  type PlayingSkillCamera,
  SkillCameraComponent,
  type SkillCameraTrack,
} from '../../components/rendering/camera/SkillCameraComponent';
import { SkeletonComponent } from '../../components/rendering/SkeletonComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';

const FORWARD: ReadonlyVec3 = [0, 0, 1];
const UP: ReadonlyVec3 = [0, 1, 0];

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
  // The lens it last set: another one found at the hand back is its owner's, and stays
  applied?: number;
}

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
  private readonly frame = mat4.create();
  private readonly animated: CameraPose = {
    position: vec3.create(),
    rotation: quat.create(),
    fov: 0,
  };
  private readonly level: CameraPose = { position: vec3.create(), rotation: quat.create(), fov: 0 };
  private readonly vector = vec3.create();
  private readonly other = vec3.create();
  private readonly sampled = quat.create();
  private readonly turn = quat.create();

  constructor() {
    super('SkillCameraSystem', SystemPriorities.SKILL_CAMERA, 'render', {
      clock: 'presentation',
    });
  }

  update(frameTime: number): void {
    const deltaTime = this.world.simulationStep(frameTime);
    for (const entity of this.world.getEntitiesWithComponents([
      CameraControlComponent,
      Camera3DComponent,
      Transform3DComponent,
      ActiveCameraTag,
    ])) {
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
        if (host) {
          const left = this.world.getEntityById(held.host)?.tryGetComponent(SkillCameraComponent);
          if (left) left.playing = undefined;
        }
        this.giveBack(entity.id, camera, held);
      }
      if (!host || !state) continue;
      const skills = host.tryGetComponent(SkillCameraComponent);
      const cast = host.tryGetComponent(SkillCastComponent);
      if (!skills || !cast) continue;
      if (!this.hostFrame(host, skills, this.frame)) continue;

      if (cast.cast !== skills.cast) {
        skills.cast = cast.cast;
        skills.started = new Set();
      }
      if (cast.skill !== undefined) {
        (skills.bySkill.get(cast.skill) ?? []).forEach((action, index) => {
          if (skills.started.has(index) || action.start > cast.elapsed) return;
          skills.started.add(index);
          skills.playing = {
            action,
            // Ran into this frame by the time the cast is at; the clip's clock adds the frame
            time: Math.max(0, cast.elapsed - action.start - deltaTime),
            startFrame: new Float32Array(this.frame),
            previousYaw: state.yaw,
            blend: undefined,
          };
        });
      }

      const playing = skills.playing;
      if (playing && !this.takeOvers.has(entity.id)) {
        this.takeOvers.set(entity.id, { host: host.id, fov: camera.fov });
      }
      const takeOver = this.takeOvers.get(entity.id);
      if (!playing || !takeOver) continue;
      const { action } = playing;
      if (playing.blend === undefined) {
        playing.time = Math.min(action.duration, playing.time + deltaTime);
        if (playing.time >= action.duration) {
          this.animatedPose(playing, this.frame, takeOver.fov, this.animated);
          state.yaw = this.inheritedYaw(playing, this.animated.rotation, this.frame);
          playing.blend = 0;
        }
      } else {
        playing.blend += deltaTime;
      }
      if (playing.blend !== undefined && playing.blend >= action.easeOut) {
        skills.playing = undefined;
        this.giveBack(entity.id, camera, takeOver);
        continue;
      }

      this.animatedPose(playing, this.frame, takeOver.fov, this.animated);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      const pose = this.animated;
      if (playing.blend !== undefined) {
        // The follow camera's pose this frame, blended in
        const position = transform.getPosition();
        vec3.set(this.level.position, position[0], position[1], position[2]);
        const target = camera.getTarget();
        vec3.subtract(this.vector, [target[0], target[1], target[2]], this.level.position);
        lookRotation(this.level.rotation, this.vector, UP);
        const t = playing.blend / action.easeOut;
        const w = t * t * (3 - 2 * t);
        vec3.lerp(pose.position, pose.position, this.level.position, w);
        quat.slerp(pose.rotation, pose.rotation, this.level.rotation, w);
        pose.fov += (takeOver.fov - pose.fov) * w;
      }
      this.apply(transform, camera, pose);
      takeOver.applied = camera.fov;
    }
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
    if (camera.fov === takeOver.applied) camera.fov = takeOver.fov;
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
