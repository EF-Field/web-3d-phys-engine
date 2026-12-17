import type { AnimationClip } from '../clip/types';
import { stanceSpeedOf } from './gait';
import type { LocomotionGait, LocomotionSet } from './graph';
import { takeoffTimeOf } from './takeoff';

/** What a locomotion set's clips say about moving with them. */
export interface LocomotionMeasures {
  // Each gait cycle's ground speed, in the units `scale` turns the clips' into
  gaitSpeeds: Record<LocomotionGait, number>;
  // Seconds from a jump's start to its takeoff; undefined where the set has no jump start
  jumpDelay: number | undefined;
}

/**
 * Measures a locomotion set from its clips (`clip` gives one by its name in the set). `scale` turns
 * the clips' normalized units into the character's: a humanoid Avatar's human scale. One takeoff
 * delay serves every jump (as the data's MovementSetting `_jumpDelay` does): the median of the jump
 * starts' own takeoffs.
 */
export function measureLocomotion(
  set: LocomotionSet,
  clip: (name: string) => AnimationClip,
  scale: number,
): LocomotionMeasures {
  const gaitSpeeds = {} as Record<LocomotionGait, number>;
  for (const [gait, name] of Object.entries(set.cycles) as [LocomotionGait, string][]) {
    const speed = stanceSpeedOf(clip(name));
    if (speed === undefined) throw new Error(`${name} carries no body transform or feet to pace`);
    gaitSpeeds[gait] = speed * scale;
  }
  const takeoffs = Object.values(set.jumps.starts)
    .flatMap((feet) => Object.values(feet ?? {}))
    .map((start) => takeoffTimeOf(clip(start.clip)))
    .filter((time): time is number => time !== undefined)
    .sort((a, b) => a - b);
  return { gaitSpeeds, jumpDelay: takeoffs[takeoffs.length >> 1] };
}

/**
 * How fast a set's strafe carries the character, in the units `scale` turns the clips' into: the
 * slowest of its steps', at the rate they are played. Undefined without a strafe.
 */
export function measureStrafe(
  set: LocomotionSet,
  clip: (name: string) => AnimationClip,
  scale: number,
): number | undefined {
  if (!set.strafe) return undefined;
  const { left, right, back, rate } = set.strafe;
  const speeds = [left, right, back].map((name) => {
    const speed = stanceSpeedOf(clip(name));
    if (speed === undefined) throw new Error(`${name} carries no body transform or feet to pace`);
    return speed;
  });
  return Math.min(...speeds) * rate * scale;
}
