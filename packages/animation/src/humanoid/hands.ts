import { quat, vec3 } from 'gl-matrix';
import type { AnimationClip } from '../clip/types';
import { sampleAnimationSampler } from '../clip/sampler';
import { sampleHumanoidRoot } from './clip';
import type { HumanoidRoot } from './humanoid';

const HANDS = ['LeftHand', 'RightHand'] as const;

/**
 * How fast a humanoid clip moves the faster of its hands at `time` (s), in the Avatar's
 * normalized units (≈ m) per second: its IK goals as the body turns them, over the clip's own
 * sample step. The body's travel is left out, so a hand carried along by a dash is still.
 * Undefined for a clip that is not humanoid or keys no hands.
 */
export function handSpeedAt(clip: AnimationClip, time: number): number | undefined {
  const humanoid = clip.humanoid;
  const goals = HANDS.map((hand) => humanoid?.goals[hand]);
  if (!humanoid || !humanoid.root || goals.some((goal) => !goal)) return undefined;
  const dt = 1 / humanoid.sampleRate;
  const t0 = Math.max(0, Math.min(time, clip.duration - dt));
  const body: HumanoidRoot = { translation: vec3.create(), rotation: quat.create() };
  const at = new Float32Array(3);
  const place = (goal: (typeof goals)[number], t: number) => {
    sampleHumanoidRoot(humanoid, t, body, body);
    sampleAnimationSampler(goal!.translation, t, 3, false, at, 0);
    return vec3.transformQuat(vec3.create(), at as unknown as vec3, body.rotation);
  };
  return Math.max(
    ...goals.map((goal) => vec3.distance(place(goal, t0), place(goal, t0 + dt)) / dt),
  );
}
