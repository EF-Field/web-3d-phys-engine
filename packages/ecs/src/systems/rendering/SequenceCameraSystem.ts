import { mat4, quat, vec3, type ReadonlyVec3 } from 'gl-matrix';
import { createCameraPose, lookRotation, type CameraPose } from '@animation/camera/pose';
import { screenAt, shotSharesAt } from '@animation/cutscene/evaluate';
import type { CutsceneCameraPose } from '@animation/cutscene/types';
import { itemTimeAt, type SequenceShare } from '@animation/sequence/evaluate';
import { CutsceneComponent } from '../../components/cutscene/CutsceneComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { lensFocus } from '../../components/rendering/camera/lensFocus';
import { RootFrameComponent } from '../../components/rendering/RootFrameComponent';
import { SequenceComponent } from '../../components/rendering/SequenceComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { cutsceneFrame } from '../../entities/cutscene';

const FORWARD: ReadonlyVec3 = [0, 0, 1];
const UP: ReadonlyVec3 = [0, 1, 0];

/**
 * A timeline's camera track (SequenceComponent with `camera` on) takes the active camera's view
 * while one of its camera items runs, and gives it back — lens and up as they were — in a gap
 * or once the component lets go. The track is authored on the stage the character's motion is
 * placed on: its home (RootFrameComponent), else the entity's transform.
 *
 * A cutscene's shots (CutsceneComponent) come before any such track, in the cutscene's own frame:
 * cut or blended from one to the next, and from the viewer's camera where a shot fades in out of
 * a gap. The shot's focus and the cutscene's fades and bars go to the camera with them.
 *
 * Runs after the camera controllers have placed the camera this frame, over their pose; the
 * controller's own state is untouched, so the view it gets back is the one it kept.
 */
export class SequenceCameraSystem extends System {
  // What the track changed on a camera entity, by its id
  private readonly takeOvers = new Map<string, { fov: number; far: number }>();
  // The cameras that show a cutscene's fades and bars, by their entity's id
  private readonly covered = new Set<string>();
  private readonly pose = createCameraPose();
  private readonly viewer = createCameraPose();
  private readonly sampled: CutsceneCameraPose = createCameraPose();
  private readonly shares: SequenceShare[] = [];
  private readonly stage = mat4.create();
  private readonly turn = quat.create();
  private readonly vector = vec3.create();

  constructor() {
    super('SequenceCameraSystem', SystemPriorities.SKILL_CAMERA, 'render');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([CutsceneComponent])[0]
      ?.tryGetComponent(CutsceneComponent);
    const tracked = !scene && this.trackPose();
    for (const entity of this.world.getEntitiesWithComponents([
      Camera3DComponent,
      Transform3DComponent,
      ActiveCameraTag,
    ])) {
      const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      if (scene) {
        camera.cover = screenAt(scene.cutscene.screen, scene.time);
        this.covered.add(entity.id);
      } else if (this.covered.delete(entity.id)) {
        camera.cover = undefined;
      }
      const held = this.takeOvers.get(entity.id);
      const fov = held?.fov ?? camera.fov;
      const taken = scene ? this.shotPose(scene, transform, camera, fov) : tracked;
      if (!taken) {
        if (held) this.giveBack(entity.id, camera, held);
        continue;
      }
      if (!held) this.takeOvers.set(entity.id, { fov, far: camera.far });
      const farPlane = scene?.cutscene.farPlane;
      camera.far = farPlane ? farPlane * scene!.unitsPerMetre : (held?.far ?? camera.far);
      this.apply(transform, camera);
    }
  }

  // The running camera item of the first timeline with one, in the world, into `pose`
  private trackPose(): boolean {
    for (const entity of this.world.getEntitiesWithComponents([SequenceComponent])) {
      const sequence = entity.getComponent<SequenceComponent>(SequenceComponent.componentName);
      if (sequence.camera && sequence.run?.camera(this.pose)) return this.stageOf(entity);
    }
    return false;
  }

  // Places `pose` on the stage the entity's track is authored on
  private stageOf(host: Entity): boolean {
    const home = host.tryGetComponent(RootFrameComponent)?.home;
    if (home) {
      mat4.fromRotationTranslationScale(this.stage, home.rotation, home.position, home.scale);
    } else {
      const transform = host.tryGetComponent(Transform3DComponent);
      if (!transform) return false;
      transform.getWorldMatrix(this.stage);
    }
    this.toWorld(this.pose);
    return true;
  }

  // The cutscene's shots now, over the viewer's camera, into `pose`; false where none has a share
  private shotPose(
    scene: CutsceneComponent,
    transform: Transform3DComponent,
    camera: Camera3DComponent,
    fov: number,
  ): boolean {
    const { pose, sampled } = this;
    cutsceneFrame(this.stage, scene.cutscene.origin, scene.unitsPerMetre);
    shotSharesAt(scene.shots, scene.time, this.shares);
    let total = 0;
    camera.focus = undefined;
    for (const { item, weight } of this.shares) {
      const sample = scene.sources.camera(item.source);
      if (!sample) continue;
      sampled.focus = undefined;
      sample(itemTimeAt(item, scene.time), sampled);
      // The lens is focused as the shot coming in is
      if (total === 0) camera.focus = lensFocus(sampled.focus, sampled.fov, scene.unitsPerMetre);
      this.toWorld(sampled);
      total += weight;
      blend(pose, sampled, weight / total);
    }
    if (total === 0) return false;
    if (total < 1) blend(pose, this.viewerPose(transform, camera, fov), 1 - total);
    return true;
  }

  private viewerPose(
    transform: Transform3DComponent,
    camera: Camera3DComponent,
    fov: number,
  ): CameraPose {
    const { viewer, vector } = this;
    const target = camera.getTarget();
    vec3.copy(viewer.position, transform.getPosition());
    vec3.subtract(vector, target, viewer.position);
    lookRotation(viewer.rotation, vector, camera.up);
    viewer.fov = fov;
    return viewer;
  }

  private toWorld(pose: CameraPose): void {
    vec3.transformMat4(pose.position, pose.position, this.stage);
    mat4.getRotation(this.turn, this.stage);
    quat.normalize(this.turn, this.turn);
    quat.multiply(pose.rotation, this.turn, pose.rotation);
  }

  private apply(transform: Transform3DComponent, camera: Camera3DComponent): void {
    const { position, rotation, fov } = this.pose;
    transform.setPosition([position[0], position[1], position[2]]);
    vec3.transformQuat(this.vector, FORWARD, rotation);
    camera.setTarget([
      position[0] + this.vector[0],
      position[1] + this.vector[1],
      position[2] + this.vector[2],
    ]);
    vec3.transformQuat(this.vector, UP, rotation);
    camera.setUp([this.vector[0], this.vector[1], this.vector[2]]);
    camera.fov = fov;
  }

  private giveBack(
    id: string,
    camera: Camera3DComponent,
    held: { fov: number; far: number },
  ): void {
    camera.fov = held.fov;
    camera.far = held.far;
    camera.focus = undefined;
    camera.setUp([UP[0], UP[1], UP[2]]);
    this.takeOvers.delete(id);
  }
}

// out ← out to `pose` by `share`; a share of 1 is `pose`
function blend(out: CameraPose, pose: CameraPose, share: number): void {
  if (share === 1) {
    vec3.copy(out.position, pose.position);
    quat.copy(out.rotation, pose.rotation);
    out.fov = pose.fov;
    return;
  }
  vec3.lerp(out.position, out.position, pose.position, share);
  quat.slerp(out.rotation, out.rotation, pose.rotation, share);
  out.fov += (pose.fov - out.fov) * share;
}
