import { Physics } from '@physics';
import { Input3DComponent } from '../../components/interaction/Input3DComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../components/rendering/camera/Camera3DComponent';
import { CameraControlComponent } from '../../components/rendering/camera/CameraControlComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { isSceneSurfaceEvent } from '../../utils/sceneSurface';
import { wheelZoomFactor } from './wheelZoom';
import { mat4, vec3 } from 'gl-matrix';

/**
 * Third-person cameras (CameraControlComponent in 'follow' mode): the camera looks at a point
 * of its target entity from a distance, turned by the mouse while the cursor is locked to it
 * (else by dragging with the left button) and pulled in
 * or out by the wheel. The look-at point trails the target's point by the config's damping, so
 * the camera eases into a start or a stop instead of being bolted to the character.
 *
 * Runs last among the render systems, on the frame's final transforms: the camera sees the
 * character where it is drawn this frame.
 */
export class FollowCameraSystem extends System {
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
              config.minPitch,
              Math.min(config.maxPitch, state.pitch + dy * config.rotationSensitivity),
            );
          }
          input.clearMouseDelta();
        }
        const pinch = input.takePinch();
        if (pinch !== 1) {
          state.distance = Math.max(
            config.minDistance,
            Math.min(config.maxDistance, state.distance * pinch),
          );
        }
      }

      vec3.transformMat4(this.point, config.offset, followed.getWorldMatrix(this.followedWorld));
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
      const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
      camera.setTarget([point[0], point[1], point[2]]);
      // The camera's up is part of the view this controller owns: the controller that held the
      // camera before (the orbit's tilted up) would otherwise roll the view as the yaw turns
      camera.setUp([0, 1, 0]);
    }
  }

  private handleWheel = (event: WheelEvent): void => {
    // Over UI overlays the wheel belongs to the panel
    if (!isSceneSurfaceEvent(event)) return;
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
      state.distance = Math.max(
        config.minDistance,
        Math.min(
          config.maxDistance,
          state.distance * wheelZoomFactor(event.deltaY, config.zoomSensitivity),
        ),
      );
    }
  };
}
