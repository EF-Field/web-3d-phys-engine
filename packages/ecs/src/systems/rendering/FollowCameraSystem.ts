import { Physics } from '@physics';
import { PlayerControlComponent } from '../../components/movement/PlayerControlComponent';
import { Input3DComponent } from '../../components/interaction/Input3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import type { CameraControlState } from '../../components/rendering/camera/CameraControlTypes';
import { SystemPriorities } from '../../constants/systemPriorities';
import type { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';
import { isSceneSurfaceEvent } from '../../utils/sceneSurface';
import { wrapAngle } from '../movement/angles';
import { withinNeck } from '../movement/facing';
import {
  FIRST_PERSON_PITCH,
  firstPersonOf,
  firstPersonSettings,
  headPoints,
  setFollowView,
} from './firstPerson';
import { wheelZoomFactor } from './wheelZoom';
import { mat4, vec3 } from 'gl-matrix';

// Time constant, seconds, of the eye's approach to where the head carries it: the step's bob comes
// through, its jolts do not
const EYE_DAMPING = 0.05;
// The same for a view the head turns
const HEAD_DAMPING = 0.12;
// Wheel events closer together than this, in ms, are one gesture: a trackpad's run-out does not
// carry a zoom on into the first person
const WHEEL_GESTURE = 150;

/**
 * Third-person cameras (CameraControlComponent in 'follow' mode): the camera looks at a point
 * of its target entity from a distance, turned by the mouse while the cursor is locked to it
 * (else by dragging with the left button) and pulled in
 * or out by the wheel. The look-at point trails the target's point by the config's damping, so
 * the camera eases into a start or a stop instead of being bolted to the character.
 *
 * In first person (the config's `view`, setFollowView) it stands at the target's eyes instead,
 * turned by the mouse alone, with a lens of its own; the wheel turned in again from the nearest
 * distance enters it, turned out leaves it.
 *
 * Runs last among the render systems, on the frame's final transforms: the camera sees the
 * character where it is drawn this frame.
 */
export class FollowCameraSystem extends System {
  // The fov of each camera in first person, given back when it no longer is
  private readonly lenses = new Map<string, number>();
  private lastWheel = -Infinity;
  private readonly head = vec3.create();
  private readonly eye = vec3.create();
  private readonly point = vec3.create();
  private readonly followedWorld = mat4.create();

  constructor() {
    super('FollowCameraSystem', SystemPriorities.FOLLOW_CAMERA, 'render', {
      clock: 'presentation',
    });
  }

  init(): void {
    document.addEventListener('wheel', this.handleWheel, { passive: false });
  }

  destroy(): void {
    document.removeEventListener('wheel', this.handleWheel);
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([
      CameraControlComponent,
      Camera3DComponent,
      Transform3DComponent,
      ActiveCameraTag,
    ])) {
      const control = entity.getComponent<CameraControlComponent>(
        CameraControlComponent.componentName,
      );
      const config = control.getFollowConfig();
      const state = control.getFollowState();
      const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      const first = firstPersonOf(this.world, control) !== undefined;
      this.fitLens(entity.id, camera, first);
      if (control.getMode() !== 'follow' || !config || !state) continue;
      const target = config.target ? this.world.getEntityById(config.target) : undefined;
      const followed = target?.tryGetComponent(Transform3DComponent);
      if (!followed) continue;

      const input = entity.tryGetComponent(Input3DComponent);
      if (input) {
        const [dx, dy] = input.getMouseDelta();
        if (dx !== 0 || dy !== 0) {
          const mouse = input.getState();
          if (mouse.isMouseLocked || mouse.mouseButtons.has(0)) {
            state.yaw -= dx * config.rotationSensitivity;
            state.pitch = Math.max(
              first ? -FIRST_PERSON_PITCH : config.minPitch,
              Math.min(
                first ? FIRST_PERSON_PITCH : config.maxPitch,
                state.pitch + dy * config.rotationSensitivity,
              ),
            );
          }
          input.clearMouseDelta();
        }
        const pinch = input.takePinch();
        if (pinch !== 1 && !first) {
          state.distance = Math.max(
            config.minDistance,
            Math.min(config.maxDistance, state.distance * pinch),
          );
        }
      }

      vec3.transformMat4(this.point, config.offset, followed.getWorldMatrix(this.followedWorld));
      if (first && headPoints(target!, this.head, this.eye)) {
        if (!target!.tryGetComponent(PlayerControlComponent)) this.turnWithHead(state, deltaTime);
        this.placeAtEye(state, deltaTime, entity, camera);
        continue;
      }
      if (!state.point) {
        state.point = [this.point[0], this.point[1], this.point[2]];
      } else {
        const k = Physics.approach(deltaTime, config.damping);
        for (let i = 0; i < 3; i++) state.point[i] += (this.point[i] - state.point[i]) * k;
      }

      const distance = state.distance * followed.scale[0];
      const point = state.point;
      const transform = entity.getComponent<Transform3DComponent>(
        Transform3DComponent.componentName,
      );
      transform.setPosition([
        point[0] + distance * Math.cos(state.pitch) * Math.sin(state.yaw),
        point[1] + distance * Math.sin(state.pitch),
        point[2] + distance * Math.cos(state.pitch) * Math.cos(state.yaw),
      ]);
      camera.setTarget([point[0], point[1], point[2]]);
      // The camera's up is part of the view this controller owns: the controller that held the
      // camera before (the orbit's tilted up) would otherwise roll the view as the yaw turns
      camera.setUp([0, 1, 0]);
    }
  }

  // The view of a character no one steers: its head turns the view with it, and the mouse looks
  // about from there as far as the eyes and neck reach. One that is steered turns its body after
  // the view instead (CharacterMovementSystem).
  private turnWithHead(state: NonNullable<CameraControlState['follow']>, deltaTime: number): void {
    const x = this.eye[0] - this.head[0];
    const z = this.eye[2] - this.head[2];
    if (x === 0 && z === 0) return;
    const facing = Math.atan2(-x, -z);
    if (state.headYaw === undefined) {
      state.headYaw = state.yaw = facing;
      return;
    }
    const turn = wrapAngle(facing - state.headYaw) * Physics.approach(deltaTime, HEAD_DAMPING);
    state.headYaw += turn;
    state.yaw = withinNeck(state.yaw + turn, state.headYaw);
  }

  // The camera at the eye, the eyes turned about the head joint to the side the view looks to: a
  // view over the shoulder is out of the back of the head, not through the neck. Only the
  // head's place about the target's point is smoothed, so the camera never trails the body it
  // stands in, however fast that moves.
  private placeAtEye(
    state: NonNullable<CameraControlState['follow']>,
    deltaTime: number,
    entity: Entity,
    camera: Camera3DComponent,
  ): void {
    const ahead = Math.hypot(this.eye[0] - this.head[0], this.eye[2] - this.head[2]);
    vec3.set(this.eye, this.head[0], this.eye[1], this.head[2]);
    vec3.subtract(this.eye, this.eye, this.point);
    if (!state.eye) {
      state.eye = [this.eye[0], this.eye[1], this.eye[2]];
    } else {
      const k = Physics.approach(deltaTime, EYE_DAMPING);
      for (let i = 0; i < 3; i++) state.eye[i] += (this.eye[i] - state.eye[i]) * k;
    }
    // Where the third person takes up from
    state.point = [this.point[0], this.point[1], this.point[2]];
    const x = this.point[0] + state.eye[0] - ahead * Math.sin(state.yaw);
    const y = this.point[1] + state.eye[1];
    const z = this.point[2] + state.eye[2] - ahead * Math.cos(state.yaw);
    entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .setPosition([x, y, z]);
    // The way a camera behind the target at these angles looks
    camera.setTarget([
      x - Math.cos(state.pitch) * Math.sin(state.yaw),
      y - Math.sin(state.pitch),
      z - Math.cos(state.pitch) * Math.cos(state.yaw),
    ]);
    camera.setUp([0, 1, 0]);
  }

  private fitLens(id: string, camera: Camera3DComponent, first: boolean): void {
    const own = this.lenses.get(id);
    if (first) {
      if (own === undefined) this.lenses.set(id, camera.fov);
      camera.fov = firstPersonSettings.fov;
    } else if (own !== undefined) {
      camera.fov = own;
      this.lenses.delete(id);
    }
  }

  private handleWheel = (event: WheelEvent): void => {
    // Over UI overlays the wheel belongs to the panel
    if (!isSceneSurfaceEvent(event)) return;
    const fresh = event.timeStamp - this.lastWheel > WHEEL_GESTURE;
    this.lastWheel = event.timeStamp;
    for (const entity of this.world.getEntitiesWithComponents([
      CameraControlComponent,
      ActiveCameraTag,
    ])) {
      const control = entity.getComponent<CameraControlComponent>(
        CameraControlComponent.componentName,
      );
      const config = control.getFollowConfig();
      const state = control.getFollowState();
      if (control.getMode() !== 'follow' || !config || !state) continue;
      event.preventDefault();
      const factor = wheelZoomFactor(event.deltaY, config.zoomSensitivity);
      if (firstPersonOf(this.world, control)) {
        if (factor > 1 && config.wheelChangesView) setFollowView(this.world, entity, 'third');
        continue;
      }
      if (config.wheelChangesView && factor < 1 && fresh && state.distance <= config.minDistance) {
        setFollowView(this.world, entity, 'first');
        continue;
      }
      state.distance = Math.max(
        config.minDistance,
        Math.min(config.maxDistance, state.distance * factor),
      );
    }
  };
}
