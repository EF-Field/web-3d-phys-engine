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

/**
 * One take-over of the view on a skill's timeline (the timeline's AnimatedCameraAction): from
 * `start` seconds into the cast the track plays for `duration` seconds on its own clock, then the
 * view goes back to the third-person camera — cut, or blended over `easeOut` seconds.
 */
export interface SkillCameraAction {
  start: number;
  duration: number;
  // Seconds of the blend back; 0 cuts
  easeOut: number;
  // The track rides the host's frame as it moves and turns; what it does not follow stays as it
  // was when the take-over began
  followPosition: boolean;
  followRotation: boolean;
  yaw: SkillCameraYawInherit;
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
}

/** A take-over that has begun. */
export interface PlayingSkillCamera {
  action: SkillCameraAction;
  // Seconds of the track played
  time: number;
  // Host frame when the take-over began (for what the track does not follow)
  startFrame: Float32Array;
  // The third-person camera's yaw when the take-over began
  previousYaw: number;
  // Seconds into the blend back, once the track has run its duration
  blend: number | undefined;
}

/**
 * The skill cameras of a host that the third-person camera follows: SkillCameraSystem plays
 * them as the cast its SkillCastComponent reports reaches them.
 */
export class SkillCameraComponent extends Component {
  static componentName = 'SkillCamera';

  bySkill: ReadonlyMap<string, readonly SkillCameraAction[]> = new Map();
  mount: SkillCameraMount = { node: 0, local: new Float32Array(16) };
  // The cast last seen (SkillCastComponent.cast) and the indices of its actions that have begun
  cast = 0;
  started = new Set<number>();
  playing: PlayingSkillCamera | undefined = undefined;

  constructor(props: SkillCameraProps) {
    super(SkillCameraComponent.componentName);
    this.bySkill = props.bySkill;
    this.mount = props.mount;
  }

  recreate(props: SkillCameraProps): void {
    this.reset();
    this.bySkill = props.bySkill;
    this.mount = props.mount;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.mount = { node: 0, local: new Float32Array(16) };
    this.cast = 0;
    this.started = new Set();
    this.playing = undefined;
  }
}
