import type { ReadonlyMat4 } from 'gl-matrix';
import { Component } from '../../../core/ecs/Component';

/**
 * A camera clip: the camera's pose in its host's frame, sampled per frame. Vectors and rotations
 * are in the engine's frame; the camera looks along its local +Z with +Y up.
 */
export interface SkillCameraTrack {
  sampleRate: number;
  frameCount: number;
  // xyz per frame, in the host's model units
  position: Float32Array;
  // Quaternion xyzw per frame
  rotation: Float32Array;
  // Vertical field of view in degrees per frame; null where the clip leaves the lens alone
  fov: Float32Array | null;
}

/** Where the third-person camera turns to when a skill camera hands the view back. */
export type SkillCameraYawInherit =
  // The yaw it had before the skill camera took over
  | { kind: 'previous' }
  // The skill camera's own yaw at its end
  | { kind: 'animated' }
  // The host's facing turned by `degrees`
  | { kind: 'custom'; degrees: number };

/** Where the third-person camera's elevation goes when a skill camera hands the view back. */
export type SkillCameraPitchInherit =
  | { kind: 'previous' }
  | { kind: 'animated' }
  | { kind: 'custom'; value: number };

/** Where the third-person camera's zoom distance goes when a skill camera hands the view back. */
export type SkillCameraZoomInherit =
  | { kind: 'previous' }
  | { kind: 'animated' }
  | { kind: 'custom'; scale: number };

/** Camera impulse (CameraImpulseAction) fired at `start` seconds into a skill cast. */
export interface SkillCameraImpulseAction {
  start: number;
  duration: number;
  amplitude: number;
  frequency: number;
  radius: number;
  offset: readonly [number, number, number];
}

/** Time-scale modulation (HitStopAction / TimeDilationAction / UltimateTimeAction) on a skill. */
export interface SkillTimeScaleAction {
  kind: 'hitStop' | 'timeDilation' | 'ultimateTime';
  start: number;
  end: number;
  timeScale: number;
  scope: 'host' | 'world';
  affectSelf?: boolean;
}

/** Actor visibility window (ShowHideActorAction) on a skill. */
export interface SkillActorVisibilityAction {
  start: number;
  end: number;
  visible: boolean;
}

/**
 * One take-over of the view on a skill's timeline (the timeline's AnimatedCameraAction): from
 * `start` seconds into the cast the track plays for `duration` seconds on its own clock, then the
 * view goes back to the third-person camera — cut, or blended over `easeOut` seconds.
 */
export interface SkillCameraAction {
  start: number;
  duration: number;
  // Seconds of the blend in at start; 0 cuts
  easeIn?: number;
  // Seconds of the blend back; 0 cuts
  easeOut: number;
  // The track rides the host's frame as it moves and turns; what it does not follow stays as it
  // was when the take-over began
  followPosition: boolean;
  followRotation: boolean;
  // Suppresses non-essential entity render VFX while this camera take-over is active
  hideAllRendererEffect?: boolean;
  // When true, advances the camera clip on the world's scaled simulation clock
  affectedByTimeScale?: boolean;
  yaw: SkillCameraYawInherit;
  pitch?: SkillCameraPitchInherit;
  zoom?: SkillCameraZoomInherit;
  track: SkillCameraTrack;
}

export interface SkillCameraMount {
  // Index into the host model's nodes
  node: number;
  // From the node's frame to the frame the tracks are authored in, column-major 4x4
  local: ReadonlyMat4;
}

export interface SkillCameraProps {
  // By skill id, the take-overs on its timeline
  bySkill: ReadonlyMap<string, readonly SkillCameraAction[]>;
  mount: SkillCameraMount;
  impulses?: ReadonlyMap<string, readonly SkillCameraImpulseAction[]>;
  timeScales?: ReadonlyMap<string, readonly SkillTimeScaleAction[]>;
  actorVisibilities?: ReadonlyMap<string, readonly SkillActorVisibilityAction[]>;
}

/** A take-over that has begun. */
export interface PlayingSkillCamera {
  action: SkillCameraAction;
  // Seconds of the track played
  time: number;
  // Host frame when the take-over began (for what the track does not follow)
  startFrame: Float32Array;
  // The third-person camera's yaw, pitch, and distance when the take-over began
  previousYaw: number;
  previousPitch: number;
  previousDistance: number;
  // Seconds into the blend back, once the track has run its duration
  blend: number | undefined;
}

const EMPTY_IMPULSES: ReadonlyMap<string, readonly SkillCameraImpulseAction[]> = new Map();
const EMPTY_TIME_SCALES: ReadonlyMap<string, readonly SkillTimeScaleAction[]> = new Map();
const EMPTY_VISIBILITIES: ReadonlyMap<string, readonly SkillActorVisibilityAction[]> = new Map();

/**
 * The skill cameras of a host that the third-person camera follows: SkillCameraSystem plays
 * them as the cast its SkillCastComponent reports reaches them.
 */
export class SkillCameraComponent extends Component {
  static componentName = 'SkillCamera';

  bySkill: ReadonlyMap<string, readonly SkillCameraAction[]> = new Map();
  impulses: ReadonlyMap<string, readonly SkillCameraImpulseAction[]> = EMPTY_IMPULSES;
  timeScales: ReadonlyMap<string, readonly SkillTimeScaleAction[]> = EMPTY_TIME_SCALES;
  actorVisibilities: ReadonlyMap<string, readonly SkillActorVisibilityAction[]> = EMPTY_VISIBILITIES;
  mount: SkillCameraMount = { node: 0, local: new Float32Array(16) };
  // The cast last seen (SkillCastComponent.cast) and the indices of its actions that have begun
  cast = 0;
  started = new Set<number>();
  startedImpulses = new Set<number>();
  startedTimeScales = new Set<number>();
  playing: PlayingSkillCamera | undefined = undefined;
  // Active hideAllRendererEffect state exposed to WebGPURenderSystem while take-over is active
  hideAllRendererEffect = false;

  constructor(props: SkillCameraProps) {
    super(SkillCameraComponent.componentName);
    this.bySkill = props.bySkill;
    this.mount = props.mount;
    this.impulses = props.impulses ?? EMPTY_IMPULSES;
    this.timeScales = props.timeScales ?? EMPTY_TIME_SCALES;
    this.actorVisibilities = props.actorVisibilities ?? EMPTY_VISIBILITIES;
  }

  recreate(props: SkillCameraProps): void {
    this.reset();
    this.bySkill = props.bySkill;
    this.mount = props.mount;
    this.impulses = props.impulses ?? EMPTY_IMPULSES;
    this.timeScales = props.timeScales ?? EMPTY_TIME_SCALES;
    this.actorVisibilities = props.actorVisibilities ?? EMPTY_VISIBILITIES;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.impulses = EMPTY_IMPULSES;
    this.timeScales = EMPTY_TIME_SCALES;
    this.actorVisibilities = EMPTY_VISIBILITIES;
    this.mount = { node: 0, local: new Float32Array(16) };
    this.cast = 0;
    this.started = new Set();
    this.startedImpulses = new Set();
    this.startedTimeScales = new Set();
    this.playing = undefined;
    this.hideAllRendererEffect = false;
  }
}
