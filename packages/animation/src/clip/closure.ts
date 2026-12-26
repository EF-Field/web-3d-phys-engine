import { quat, vec3 } from 'gl-matrix';
import type { AnimationClip } from './types';

/** How far a joint's local transform may be apart at a clip's two ends for it to close. */
export interface ClosureTolerance {
  // Radians
  rotation: number;
  // In the model's units
  translation: number;
}

// Loops lie well under these, one-shot clips tens of degrees over
const CLOSED: ClosureTolerance = { rotation: (3 * Math.PI) / 180, translation: 0.01 };

/**
 * Whether the clip ends in the pose it starts in: every joint's rotation and translation at its
 * last key within `tolerance` of its first. Scale and weights are not looked at.
 */
export function clipCloses(clip: AnimationClip, tolerance: ClosureTolerance = CLOSED): boolean {
  return clip.channels.every(({ path, sampler }) => {
    if (path !== 'rotation' && path !== 'translation') return true;
    const { output } = clip.samplers[sampler];
    if (path === 'translation') {
      const first = output.subarray(0, 3);
      const last = output.subarray(output.length - 3);
      return vec3.distance(first as vec3, last as vec3) <= tolerance.translation;
    }
    const first = quat.normalize(quat.create(), output.subarray(0, 4) as quat);
    const last = quat.normalize(quat.create(), output.subarray(output.length - 4) as quat);
    return 2 * Math.acos(Math.min(1, Math.abs(quat.dot(first, last)))) <= tolerance.rotation;
  });
}
