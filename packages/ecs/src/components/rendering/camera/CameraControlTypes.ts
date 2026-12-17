import { Vec3 } from '@ecs/types/types';

/**
 * Camera control modes for different interaction styles
 */
export type CameraControlMode = 'fps' | 'orbit' | 'free' | 'fixed' | 'follow';

/**
 * Camera control configuration interface
 */
export interface CameraControlConfig {
  mode: CameraControlMode;

  // FPS mode settings
  fps?: {
    mouseSensitivity: number;
    invertY: boolean;
    pitchClamp: {
      min: number; // in radians
      max: number; // in radians
    };
  };

  // Orbit mode settings
  orbit?: {
    target: Vec3; // Point to orbit around
    distance: number; // Distance from target
    minDistance: number;
    maxDistance: number;
    panSensitivity: number; // Mouse pan sensitivity
    zoomSensitivity: number; // Mouse wheel zoom sensitivity
    rotationSensitivity: number; // Mouse rotation sensitivity
    moveSpeed: number; // WASD keyboard movement speed
    enablePan: boolean; // Allow panning with the pan button and the keys
    enableZoom: boolean; // Allow zooming with mouse wheel
    enableRotation: boolean; // Allow rotation with the rotate button
    // Mouse buttons (MouseEvent.button) whose drag rotates around the target and pans it
    rotateButton: number;
    panButtons: readonly number[];
    // 'view' pans in the camera plane; 'ground' keeps the target at its height, moving it over
    // the horizontal plane (a drag or W moves the view across the floor, not into it)
    panPlane: 'view' | 'ground';
    // Radians above the target's horizontal plane a drag or a set view may reach; up to
    // +-PI/2, where the camera looks straight down (or up)
    minElevation: number;
    maxElevation: number;
    // Time constant, in seconds, of the exponential approach from the rendered view to the
    // goal the input writes (0 = the view is the goal, no smoothing)
    damping: number;
    // Wheel zoom dollies toward the point under the cursor on the target's plane instead of
    // toward the target itself
    zoomToCursor: boolean;
    // 'orthographic' frames at every depth what the perspective lens frames on the target's
    // plane at the orbit distance: the target plane looks the same in both, so the wheel still
    // zooms and the plane's points under the cursor do not move when the projection switches
    projection: 'perspective' | 'orthographic';
  };

  // Free mode settings (unrestricted movement)
  free?: {
    mouseSensitivity: number;
    moveSpeed: number;
    rotationSpeed: number;
  };

  // Fixed mode settings (no user control)
  fixed?: {
    // No additional settings needed
  };

  // Follow mode settings: a third-person camera on an entity, turned by the mouse
  // (FollowCameraSystem). Lengths are in the target's own units (its model space), so the
  // framing holds whatever the target's scale.
  follow?: {
    // The followed entity's id; the camera holds still without one
    target: string | undefined;
    // From behind the target, or from its eyes (EyesComponent, systems/rendering/firstPerson.ts)
    view: 'third' | 'first';
    // Whether the wheel goes on from the nearest distance into the first person, and out of it
    wheelChangesView: boolean;
    // The point of the target the camera looks at, in its model space
    offset: Vec3;
    distance: number;
    minDistance: number;
    maxDistance: number;
    rotationSensitivity: number;
    zoomSensitivity: number;
    // Elevation of the camera above the look-at point, radians
    minPitch: number;
    maxPitch: number;
    // Time constant, in seconds, of the look-at point's exponential approach to the target's
    // point: the camera trails a start or a stop instead of being bolted to the character
    damping: number;
    // The cursor is locked to the view (Input3DSystem): the mouse turns the camera without a
    // button held
    lockPointer: boolean;
  };
}

/**
 * Camera control state interface
 */
export interface CameraControlState {
  // Mouse state
  isMouseDown: boolean;
  mouseButton: number; // 0 = left, 1 = right, 2 = middle
  lastMouseX: number;
  lastMouseY: number;

  // Orbit mode specific state. The rendered view (azimuth/elevation/distance and the config's
  // target) approaches the goal every tick; input and the view API write the goal, which is
  // what gives drags their damping and preset changes their transition.
  orbit?: {
    azimuth: number; // Horizontal angle around target
    elevation: number; // Vertical angle around target
    distance: number; // Current distance from target
    goalAzimuth: number;
    goalElevation: number;
    goalDistance: number;
    goalTarget: Vec3;
  };

  // Follow mode specific state. The camera sits at `point` + distance along (yaw, pitch), the
  // orbit convention: yaw 0 looks along -Z from +Z.
  follow?: {
    yaw: number;
    pitch: number;
    distance: number;
    // The look-at point, world space; undefined until the first frame places it on the target
    point: Vec3 | undefined;
    // In first person, the head at the eyes' height from the target's point, world space, its
    // bob smoothed; undefined
    // until the first such frame
    eye: Vec3 | undefined;
    // In first person of a character that moves by itself, the yaw (as `yaw`) its head faces,
    // smoothed; undefined until the first such frame
    headYaw: number | undefined;
  };

  // FPS mode specific state
  fps?: {
    yaw: number; // Horizontal rotation
    pitch: number; // Vertical rotation
    roll: number; // Roll rotation
  };
}

/**
 * A config update: each mode's block may be given in part, the rest keeps its value.
 */
export type CameraControlConfigUpdate = {
  [K in keyof CameraControlConfig]?: NonNullable<CameraControlConfig[K]> extends object
    ? Partial<NonNullable<CameraControlConfig[K]>>
    : CameraControlConfig[K];
};

/**
 * One orbit view, as the view API reads and writes it: a partial leaves the rest of the view
 * where it is.
 */
export interface OrbitView {
  azimuth: number;
  elevation: number;
  distance: number;
  target: Vec3;
}

/**
 * Default camera control configurations
 */
// 85 degrees: a free orbit stops short of the pole, where a drag would spin the view
export const MAX_ORBIT_ELEVATION = Math.PI / 2 - 0.1;

export const DEFAULT_CAMERA_CONTROLS: Record<CameraControlMode, CameraControlConfig> = {
  fps: {
    mode: 'fps',
    fps: {
      mouseSensitivity: 0.002,
      invertY: false,
      pitchClamp: {
        min: -Math.PI / 2 + 0.1, // -85 degrees
        max: Math.PI / 2 - 0.1, // +85 degrees
      },
    },
  },

  orbit: {
    mode: 'orbit',
    orbit: {
      target: [0, 0, 0], // Default target point (can be changed via setOrbitTarget)
      distance: 10,
      minDistance: 1,
      maxDistance: 100,
      panSensitivity: 0.01,
      zoomSensitivity: 0.002,
      rotationSensitivity: 0.005,
      moveSpeed: 5.0,
      enablePan: true,
      enableZoom: true,
      enableRotation: true,
      rotateButton: 0,
      panButtons: [2],
      panPlane: 'view',
      minElevation: -MAX_ORBIT_ELEVATION,
      maxElevation: MAX_ORBIT_ELEVATION,
      damping: 0.12,
      zoomToCursor: true,
      projection: 'perspective',
    },
  },

  free: {
    mode: 'free',
    free: {
      mouseSensitivity: 0.002,
      moveSpeed: 5.0,
      rotationSpeed: 2.0,
    },
  },

  fixed: {
    mode: 'fixed',
  },

  follow: {
    mode: 'follow',
    follow: {
      target: undefined,
      view: 'third',
      wheelChangesView: true,
      offset: [0, 1.4, 0],
      distance: 3.5,
      minDistance: 1,
      maxDistance: 8,
      rotationSensitivity: 0.005,
      zoomSensitivity: 0.002,
      minPitch: -0.6,
      // Just short of straight down: at the pole itself the world-up view is undefined
      maxPitch: Math.PI / 2 - 0.01,
      damping: 0.08,
      lockPointer: false,
    },
  },
};
