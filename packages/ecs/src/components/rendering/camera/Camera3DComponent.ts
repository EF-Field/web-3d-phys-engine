import { Component } from '@ecs/core/ecs/Component';
import { Resolution, Vec2, Vec3, ViewBounds } from '@ecs/types/types';
import type { CameraFocus, ScreenCover } from '@renderer/frame/types';
import { SerializedCamera, SerializedRay } from '@renderer/rayTracing/base/types';
import { CameraControlMode } from './CameraControlTypes';

export type ProjectionMode = 'perspective' | 'orthographic';
export type CameraMode = 'topdown' | 'sideview' | 'custom';

export interface Camera3DProps {
  fov?: number;
  facing?: number;
  height?: number;
  pitch?: number;
  projectionMode?: ProjectionMode;
  cameraMode?: CameraMode;
  controlMode?: CameraControlMode;
  resolution?: Resolution;
  viewBounds?: ViewBounds;
  isActive?: boolean;

  // Enhanced 3D properties for WebGPU compatibility
  aspectRatio?: number;
  near?: number;
  far?: number;
  target?: Vec3; // Look-at target for 3D camera
  up?: Vec3; // Up vector for 3D camera
}

export class Camera3DComponent extends Component {
  static componentName = 'Camera';

  // Vertical field of view in degrees. 50 is the mainstream 3D-viewport default (three.js's
  // PerspectiveCamera, a ~40 mm lens); a game's character screen uses a longer lens still. The
  // 90 this used to be is a first-person-shooter-wide angle whose edge stretching is visible on
  // anything near the frame border.
  fov = 50;
  facing = 0; // Angle in degrees (yaw rotation)

  // 3d properties
  pitch = 0; // pitch angle (up and down)
  roll = 0; // roll angle (rarely used)

  // projection and rendering settings
  projectionMode: ProjectionMode = 'perspective';
  cameraMode: CameraMode = 'sideview';
  controlMode: CameraControlMode = 'fps';
  near = 0.1;
  far = 1000;
  // The lens' focus (lensFocus), by whoever has the view; undefined, everything is sharp
  focus?: CameraFocus;
  // What is laid over the picture this camera takes; undefined, nothing
  cover?: ScreenCover;

  // view bounds (for ray tracing sampling)
  viewBounds: ViewBounds = {
    left: -10,
    right: 10,
    top: 10,
    bottom: -10,
  };
  resolution: Resolution = { width: 800, height: 600 };

  // control properties
  isActive = true;
  zoom = 1.0;

  // Enhanced 3D properties for WebGPU compatibility
  aspectRatio: number = 16 / 9;
  target: Vec3 = [0, 0, 0];
  up: Vec3 = [0, 1, 0];

  projectionMatrix: Float32Array = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);
  viewMatrix: Float32Array = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  // A shake of the view in the camera's own frame (x right, y up, -z forward), rewritten every
  // frame (CameraShakeSystem): the view is that of the camera's pose times this
  shake: Float32Array = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  viewProjectionMatrix: Float32Array = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ]);

  constructor(props: Camera3DProps = {}) {
    super('Camera');

    // use provided values or defaults
    this.fov = props.fov ?? 50;
    this.facing = props.facing ?? 0;
    this.pitch = props.pitch ?? 0;
    this.projectionMode = props.projectionMode ?? 'perspective';
    this.cameraMode = props.cameraMode ?? 'sideview';
    this.controlMode = props.controlMode ?? 'fps';
    this.resolution = props.resolution ?? { width: 800, height: 600 };
    this.viewBounds = props.viewBounds ?? {
      left: -10,
      right: 10,
      top: 10,
      bottom: -10,
    };
    this.isActive = props.isActive ?? true;
  }

  // Note: Position is now managed by Transform3DComponent
  // Use entity.getComponent(Transform3DComponent) to access position

  // get forward vector
  get forwardVector(): Vec3 {
    const yawRad = (this.facing * Math.PI) / 180;
    const pitchRad = (this.pitch * Math.PI) / 180;

    return [
      Math.cos(pitchRad) * Math.cos(yawRad),
      Math.cos(pitchRad) * Math.sin(yawRad),
      -Math.sin(pitchRad),
    ];
  }

  // quick set preset mode
  setTopDownMode(): void {
    this.cameraMode = 'topdown';
    this.pitch = -90; // look down
    this.projectionMode = 'orthographic';
  }

  setSideViewMode(): void {
    this.cameraMode = 'sideview';
    this.pitch = 0; // look horizontal
    this.projectionMode = 'perspective';
  }

  // calculate world coordinates based on view bounds
  screenToWorld(screenX: number, screenY: number): Vec2 {
    const normalizedX = screenX / this.resolution.width;
    const normalizedY = screenY / this.resolution.height;

    const worldX =
      this.viewBounds.left + (this.viewBounds.right - this.viewBounds.left) * normalizedX;
    const worldY =
      this.viewBounds.top + (this.viewBounds.bottom - this.viewBounds.top) * normalizedY;

    return [worldX, worldY];
  }

  /**
   * Generates a 3D ray from the camera's perspective for a given screen coordinate.
   * This function handles different camera modes (top-down, side-view, custom) and projection modes (orthographic, perspective).
   * @param screenX The X-coordinate on the screen (pixel).
   * @param screenY The Y-coordinate on the screen (pixel).
   * @param camera The serialized camera data containing its properties and settings.
   * @returns An object containing the ray's origin and direction in 3D world space.
   */
  static generateCameraRay(
    screenX: number,
    screenY: number,
    camera: SerializedCamera,
  ): SerializedRay {
    // Convert screen coordinates to normalized coordinates
    const normalizedX = screenX / camera.resolution.width;
    const normalizedY = screenY / camera.resolution.height;

    // Map to view bounds
    const worldX =
      camera.viewBounds.left + (camera.viewBounds.right - camera.viewBounds.left) * normalizedX;
    const worldY =
      camera.viewBounds.bottom + normalizedY * (camera.viewBounds.top - camera.viewBounds.bottom);

    const origin: Vec3 = [...camera.position]; // Create a copy to avoid modifying the component's position directly

    let direction: Vec3;

    if (camera.cameraMode === 'topdown') {
      // Top-down view: parallel rays pointing down
      direction = [0, 0, -1];

      // For orthographic projection in top-down, adjust the ray origin
      if (camera.projectionMode === 'orthographic') {
        origin[0] = worldX;
        origin[1] = worldY;
      }
    } else if (camera.cameraMode === 'sideview') {
      // Side view: rays from camera position to world points
      direction = [worldX - origin[0], worldY - origin[1], 0 - origin[2]]; // Assuming a target Z of 0 for sideview

      // Normalize direction
      const length = Math.sqrt(direction[0] ** 2 + direction[1] ** 2 + direction[2] ** 2);
      if (length > 0) {
        direction[0] /= length;
        direction[1] /= length;
        direction[2] /= length;
      }
    } else {
      // Custom camera mode - implement perspective calculation
      const halfFov = (camera.fov / 2) * (Math.PI / 180);
      const aspectRatio = camera.aspectRatio;

      const screenNormalizedX = (normalizedX * 2 - 1) * aspectRatio;
      const screenNormalizedY = 1 - normalizedY * 2;

      // Create direction in camera space
      const cameraDirection: Vec3 = [
        screenNormalizedX * Math.tan(halfFov),
        screenNormalizedY * Math.tan(halfFov),
        -1,
      ];

      // Apply camera rotations (facing, pitch, roll)
      direction = Camera3DComponent.applyCameraRotations(cameraDirection, camera); // Pass Camera3DComponent directly
    }

    return { origin, direction };
  }

  /**
   * Applies camera rotations (pitch, facing, roll) to a given 3D direction vector.
   * This transforms a direction from camera space to world space.
   * @param direction The 3D direction vector in camera space.
   * @param camera The Camera3DComponent instance containing its rotation properties.
   * @returns The rotated 3D direction vector in world space.
   */
  static applyCameraRotations(direction: Vec3, camera: SerializedCamera): Vec3 {
    const result: Vec3 = [...direction];

    // Apply pitch (rotation around X-axis)
    if (camera.pitch !== 0) {
      const pitchRad = (camera.pitch * Math.PI) / 180;
      const cos = Math.cos(pitchRad);
      const sin = Math.sin(pitchRad);
      const y = result[1] * cos - result[2] * sin;
      const z = result[1] * sin + result[2] * cos;
      result[1] = y;
      result[2] = z;
    }

    // Apply facing (rotation around Z-axis, yaw)
    if (camera.facing !== 0) {
      const facingRad = (camera.facing * Math.PI) / 180;
      const cos = Math.cos(facingRad);
      const sin = Math.sin(facingRad);
      const x = result[0] * cos - result[1] * sin;
      const y = result[0] * sin + result[1] * cos;
      result[0] = x;
      result[1] = y;
    }

    // Apply roll (rotation around Y-axis) - rarely used
    if (camera.roll !== 0) {
      const rollRad = (camera.roll * Math.PI) / 180;
      const cos = Math.cos(rollRad);
      const sin = Math.sin(rollRad);
      const x = result[0] * cos + result[2] * sin;
      const z = -result[0] * sin + result[2] * cos;
      result[0] = x;
      result[2] = z;
    }

    // Normalize the result
    const length = Math.sqrt(result[0] ** 2 + result[1] ** 2 + result[2] ** 2);
    if (length > 0) {
      result[0] /= length;
      result[1] /= length;
      result[2] /= length;
    }

    return result;
  }

  // update view bounds (based on camera position and zoom)
  // Note: position parameter should be passed from Transform3DComponent
  updateViewBounds(position: Vec3): void {
    const halfWidth = ((this.viewBounds.right - this.viewBounds.left) / 2) * this.zoom;
    const halfHeight = ((this.viewBounds.top - this.viewBounds.bottom) / 2) * this.zoom;

    this.viewBounds = {
      left: position[0] - halfWidth,
      right: position[0] + halfWidth,
      top: position[1] + halfHeight,
      bottom: position[1] - halfHeight,
    };
  }

  // Enhanced 3D methods for WebGPU compatibility

  /**
   * Get the aspect ratio for 3D rendering
   */
  getAspectRatio(): number {
    return this.aspectRatio;
  }

  /**
   * Set the aspect ratio for 3D rendering
   */
  setAspectRatio(aspectRatio: number): void {
    this.aspectRatio = aspectRatio;
  }

  /**
   * Get the look-at target for 3D camera
   */
  getTarget(): Vec3 {
    return this.target;
  }

  /**
   * Set the look-at target for 3D camera
   */
  setTarget(target: Vec3): void {
    this.target = target;
  }

  /**
   * Get the up vector for 3D camera
   */
  getUp(): Vec3 {
    return this.up;
  }

  /**
   * Set the up vector for 3D camera
   */
  setUp(up: Vec3): void {
    this.up = up;
  }

  /**
   * Get the projection matrix for 3D camera
   */
  getProjectionMatrix(): Float32Array {
    return this.projectionMatrix;
  }

  /**
   * Set the projection matrix for 3D camera
   */
  setProjectionMatrix(projectionMatrix: Float32Array): void {
    this.projectionMatrix = projectionMatrix;
  }

  /**
   * Get view matrix for WebGPU rendering
   * This would be calculated by the rendering system
   */
  getViewMatrix(): Float32Array {
    return this.viewMatrix;
  }

  /**
   * Set the view matrix for 3D camera
   */
  setViewMatrix(viewMatrix: Float32Array): void {
    this.viewMatrix = viewMatrix;
  }

  /**
   * Get view projection matrix for WebGPU rendering
   * This would be calculated by multiplying projection and view matrices.
   */
  getViewProjectionMatrix(): Float32Array {
    return this.viewProjectionMatrix;
  }

  /**
   * Set the view projection matrix for 3D camera
   */
  setViewProjectionMatrix(viewProjectionMatrix: Float32Array): void {
    this.viewProjectionMatrix = viewProjectionMatrix;
  }

  /**
   * Set camera to look at a specific target
   */
  lookAt(target: Vec3, up: Vec3 = [0, 1, 0]): void {
    this.target = target;
    this.up = up;
  }

  /**
   * Create a perspective camera configuration
   */
  setPerspective(fov: number, aspectRatio: number, near: number, far: number): void {
    this.fov = fov;
    this.aspectRatio = aspectRatio;
    this.near = near;
    this.far = far;
    this.projectionMode = 'perspective';
  }

  /**
   * Create an orthographic camera configuration
   */
  setOrthographic(
    left: number,
    right: number,
    top: number,
    bottom: number,
    near: number,
    far: number,
  ): void {
    this.projectionMode = 'orthographic';
    this.near = near;
    this.far = far;
    // Store orthographic bounds in viewBounds for compatibility
    this.viewBounds = { left, right, top, bottom };
  }

  // Convenient creation methods for 3D rendering
  static createPerspectiveCamera(
    fov: number = 75,
    aspectRatio: number = 16 / 9,
  ): Camera3DComponent {
    return new Camera3DComponent({
      fov,
      aspectRatio,
      projectionMode: 'perspective',
      cameraMode: 'custom',
    });
  }

  static createOrthographicCamera(
    left: number = -1,
    right: number = 1,
    top: number = 1,
    bottom: number = -1,
  ): Camera3DComponent {
    return new Camera3DComponent({
      projectionMode: 'orthographic',
      cameraMode: 'custom',
      viewBounds: { left, right, top, bottom },
    });
  }

  static createMainCamera(): Camera3DComponent {
    return new Camera3DComponent({
      fov: 75,
      aspectRatio: 16 / 9,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'fps',
      isActive: true,
    });
  }

  /**
   * Create FPS-style camera
   */
  static createFPSCamera(fov: number = 75, aspectRatio: number = 16 / 9): Camera3DComponent {
    return new Camera3DComponent({
      fov,
      aspectRatio,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'fps',
      isActive: true,
    });
  }

  /**
   * Create orbit camera (3D modeling software style)
   */
  static createOrbitCamera(
    fov: number = 75,
    aspectRatio: number = 16 / 9,
    target: Vec3 = [0, 0, 0],
  ): Camera3DComponent {
    return new Camera3DComponent({
      fov,
      aspectRatio,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'orbit',
      target,
      isActive: true,
    });
  }

  /**
   * Create free camera (unrestricted movement)
   */
  static createFreeCamera(fov: number = 75, aspectRatio: number = 16 / 9): Camera3DComponent {
    return new Camera3DComponent({
      fov,
      aspectRatio,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'free',
      isActive: true,
    });
  }

  /**
   * Create fixed camera (no user control)
   */
  static createFixedCamera(fov: number = 75, aspectRatio: number = 16 / 9): Camera3DComponent {
    return new Camera3DComponent({
      fov,
      aspectRatio,
      projectionMode: 'perspective',
      cameraMode: 'custom',
      controlMode: 'fixed',
      isActive: true,
    });
  }

  /**
   * Get current control mode
   */
  getControlMode(): CameraControlMode {
    return this.controlMode;
  }

  /**
   * Set control mode
   */
  setControlMode(mode: CameraControlMode): void {
    this.controlMode = mode;
  }

  /**
   * Check if camera is in FPS mode
   */
  isFPSMode(): boolean {
    return this.controlMode === 'fps';
  }

  /**
   * Check if camera is in orbit mode
   */
  isOrbitMode(): boolean {
    return this.controlMode === 'orbit';
  }

  /**
   * Check if camera is in free mode
   */
  isFreeMode(): boolean {
    return this.controlMode === 'free';
  }

  /**
   * Check if camera is in fixed mode
   */
  isFixedMode(): boolean {
    return this.controlMode === 'fixed';
  }
}
