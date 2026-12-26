import {
  ActiveCameraTag,
  Camera3DComponent,
  CameraControlComponent,
  Transform3DComponent,
} from '@ecs/components';
import {
  CameraControlConfig,
  CameraControlMode,
  DEFAULT_CAMERA_CONTROLS,
  type OrbitView,
} from '@ecs/components/rendering/camera/CameraControlTypes';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { Vec3 } from '@ecs/types/types';

/** A follow camera's view of its target: angles, and distance in units of the target's scale. */
export interface FollowView {
  yaw: number;
  pitch: number;
  distance: number;
}

/**
 * CameraModeManager provides utilities for managing camera control modes
 * and switching between different camera behaviors
 */
export class CameraModeManager {
  /**
   * Switch camera to FPS mode
   */
  static switchToFPSMode(entity: Entity): void {
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );

    if (camera) {
      camera.setControlMode('fps');
    }

    control.setMode('fps');
  }

  /**
   * Switch camera to orbit mode
   */
  static switchToOrbitMode(entity: Entity, target?: Vec3): void {
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );

    if (camera) {
      camera.setControlMode('orbit');
      if (target) {
        camera.setTarget(target);
      }
    }

    control.setMode('orbit');
    if (target) {
      const config = control.getOrbitConfig();
      if (config) {
        config.target[0] = target[0];
        config.target[1] = target[1];
        config.target[2] = target[2];
      }
    }
  }

  /**
   * Switch camera to free mode
   */
  static switchToFreeMode(entity: Entity): void {
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );

    if (camera) {
      camera.setControlMode('free');
    }

    control.setMode('free');
  }

  /**
   * Switch camera to fixed mode
   */
  static switchToFixedMode(entity: Entity): void {
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );

    if (camera) {
      camera.setControlMode('fixed');
    }

    control.setMode('fixed');
  }

  /**
   * Switch camera to follow `target` (FollowCameraSystem), looking at it from `yaw` / `pitch`
   * — the orbit convention, so an orbit view's azimuth and elevation carry over unchanged —
   * at `distance` (in units of the target's scale), else the config's.
   */
  static switchToFollowMode(
    world: World,
    entity: Entity,
    follow: Partial<NonNullable<CameraControlConfig['follow']>> & { target: string },
    view: { yaw: number; pitch: number; distance?: number },
  ): void {
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    let control = entity.tryGetComponent(CameraControlComponent);
    if (!control) {
      entity.addComponent(world.createComponent(CameraControlComponent, { mode: 'follow' }));
      control = entity.getComponent<CameraControlComponent>(CameraControlComponent.componentName);
    }
    camera?.setControlMode('follow');
    control.updateConfig({ follow: { ...DEFAULT_CAMERA_CONTROLS.follow.follow!, ...follow } });
    control.setMode('follow');
    const state = control.getFollowState()!;
    state.yaw = view.yaw;
    state.pitch = view.pitch;
    if (view.distance !== undefined) state.distance = view.distance;
  }

  /**
   * Hands a following camera to orbit mode without a jump. Returns the follow view it leaves,
   * to come back to with `orbitToFollow`, and the orbit view that shows the same picture: the
   * caller lands the orbit camera on it (through the orbit system's view API, which owns the
   * orbit goal and its target lock). Undefined while the follow camera has not placed itself.
   */
  static followToOrbit(
    world: World,
    camera: Entity,
  ): { follow: FollowView; orbit: OrbitView } | undefined {
    const control = camera.tryGetComponent(CameraControlComponent);
    const config = control?.getFollowConfig();
    const state = control?.getFollowState();
    const subject = config?.target ? world.getEntityById(config.target) : undefined;
    const scale = subject?.tryGetComponent(Transform3DComponent)?.scale[0];
    if (!state?.point || !scale) return undefined;
    this.switchToOrbitMode(camera);
    return {
      follow: { yaw: state.yaw, pitch: state.pitch, distance: state.distance },
      orbit: {
        azimuth: state.yaw,
        elevation: state.pitch,
        distance: state.distance * scale,
        target: [state.point[0], state.point[1], state.point[2]],
      },
    };
  }

  /** Gives the camera back to the follow camera it left with `followToOrbit`, at `view`. */
  static orbitToFollow(world: World, camera: Entity, view: FollowView): void {
    const follow = camera.tryGetComponent(CameraControlComponent)?.getFollowConfig();
    if (!follow?.target) return;
    this.switchToFollowMode(world, camera, { ...follow, target: follow.target }, view);
  }

  /**
   * The orbit camera's zoom range in the follow camera's units for `target`: the orbit config
   * measures distance in world units, the follow camera in units of its target's scale, so a
   * zoom keeps the same reach in both modes.
   */
  static followZoomRangeFor(
    camera: Entity,
    target: Entity,
  ): { minDistance: number; maxDistance: number } | undefined {
    const orbit = camera.tryGetComponent(CameraControlComponent)?.getOrbitConfig();
    const scale = target.tryGetComponent(Transform3DComponent)?.scale[0];
    if (!orbit || !scale) return undefined;
    return { minDistance: orbit.minDistance / scale, maxDistance: orbit.maxDistance / scale };
  }

  /**
   * Get current camera control mode
   */
  static getCurrentMode(entity: Entity): CameraControlMode | null {
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );
    return control ? control.getMode() : null;
  }

  /**
   * Check if camera is in a specific mode
   */
  static isInMode(entity: Entity, mode: CameraControlMode): boolean {
    return this.getCurrentMode(entity) === mode;
  }

  /**
   * Create a camera entity with specific control mode
   */
  static createCameraWithMode(
    mode: CameraControlMode,
    _position: Vec3 = [0, 0, 10],
    _target?: Vec3,
  ): Entity {
    // This would need to be called from within a World context
    // For now, return a mock entity structure
    throw new Error('createCameraWithMode must be called from within a World context');
  }

  /**
   * Setup camera for orbit mode with proper positioning
   */
  static setupOrbitCamera(entity: Entity, target: Vec3 = [0, 0, 0], distance: number = 10): void {
    const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);
    const control = entity.getComponent<CameraControlComponent>(
      CameraControlComponent.componentName,
    );

    if (!transform || !camera || !control) return;

    // Switch to orbit mode
    this.switchToOrbitMode(entity, target);

    // Position camera at distance from target
    const position: Vec3 = [
      target[0],
      target[1] + distance * 0.5, // Slightly above target
      target[2] + distance,
    ];
    transform.setPosition(position);

    // Update orbit state
    const orbitState = control.getOrbitState();
    if (orbitState) {
      orbitState.distance = distance;
      orbitState.azimuth = 0;
      orbitState.elevation = 0;
    }
  }

  /**
   * Setup camera for FPS mode
   */
  static setupFPSCamera(entity: Entity, position: Vec3 = [0, 0, 10]): void {
    const transform = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
    const camera = entity.getComponent<Camera3DComponent>(Camera3DComponent.componentName);

    if (!transform || !camera) return;

    // Switch to FPS mode
    this.switchToFPSMode(entity);

    // Set position
    transform.setPosition(position);

    // Reset camera rotation
    camera.facing = 0;
    camera.pitch = 0;
    camera.roll = 0;
  }

  /**
   * Get all camera entities in the world
   */
  static getCameraEntities(world: World): readonly Entity[] {
    return world.getEntitiesWithComponents([Camera3DComponent, ActiveCameraTag]);
  }

  /**
   * Get the active camera entity
   */
  static getActiveCamera(world: World): Entity | null {
    const cameras = this.getCameraEntities(world);
    return cameras.length > 0 ? cameras[0] : null;
  }

  /**
   * Switch active camera to a specific mode
   */
  static switchActiveCameraMode(world: World, mode: CameraControlMode, target?: Vec3): boolean {
    const activeCamera = this.getActiveCamera(world);
    if (!activeCamera) return false;

    switch (mode) {
      case 'fps':
        this.switchToFPSMode(activeCamera);
        break;
      case 'orbit':
        this.switchToOrbitMode(activeCamera, target);
        break;
      case 'free':
        this.switchToFreeMode(activeCamera);
        break;
      case 'fixed':
        this.switchToFixedMode(activeCamera);
        break;
    }

    return true;
  }

  /**
   * Cycle through camera modes
   */
  static cycleCameraMode(world: World): CameraControlMode | null {
    const activeCamera = this.getActiveCamera(world);
    if (!activeCamera) return null;

    const currentMode = this.getCurrentMode(activeCamera);
    const modes: CameraControlMode[] = ['fps', 'orbit', 'free', 'fixed'];
    const currentIndex = modes.indexOf(currentMode || 'fps');
    const nextIndex = (currentIndex + 1) % modes.length;
    const nextMode = modes[nextIndex];

    this.switchActiveCameraMode(world, nextMode);
    return nextMode;
  }
}
