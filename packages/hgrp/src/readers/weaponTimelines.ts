import type {
  SkillWeaponMount,
  SkillWeaponTimeline,
} from '@ecs/components/combat/SkillWeaponComponent';
import type { AnimParamWrite } from '@animation/graph/program';
import type { HGRPAnimatorParameterWrite, HGRPBattle } from '../formats/battle';

/**
 * What the skills' timelines do to the weapon `weaponIndex`, by skill, in seconds: where they show
 * and hide it, what they write to its Animator, and where they move it. `parameterOf` reads an
 * Animator write on the weapon's own controller, `mountOf` a MountPoint of the character
 * (undefined for one it cannot carry the weapon on).
 */
export function weaponTimelines(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
  weaponIndex: number,
  parameterOf: (write: HGRPAnimatorParameterWrite) => AnimParamWrite | undefined,
  mountOf: (mountPoint: string) => SkillWeaponMount | undefined,
): Map<string, SkillWeaponTimeline> {
  const bySkill = new Map<string, SkillWeaponTimeline>();
  for (const skillId of skillIds) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const seconds = (frame: number) => frame / skill.frameRate;
    const visibility: SkillWeaponTimeline['visibility'][number][] = [];
    const animations: SkillWeaponTimeline['animations'][number][] = [];
    const moves: SkillWeaponTimeline['mounts'][number][] = [];
    for (const action of skill.actions) {
      if (action.kind === 'weaponVisible') {
        if (action.weapon === 'all' || action.weapon === weaponIndex) {
          visibility.push({ start: seconds(action.start), visible: action.visible });
        }
      } else if (action.kind === 'weaponAnimation' && action.weapon === weaponIndex) {
        const set = parameterOf(action.set);
        if (!set) continue;
        animations.push({
          start: seconds(action.start),
          end: seconds(action.end),
          set,
          onEnd: action.onEnd ? parameterOf(action.onEnd) : undefined,
          onInterrupt: action.onInterrupt ? parameterOf(action.onInterrupt) : undefined,
        });
      } else if (action.kind === 'weaponMount' && action.weapon === weaponIndex) {
        const idle = action.idle === null ? undefined : mountOf(action.idle);
        const fight = action.fight === null ? undefined : mountOf(action.fight);
        if (idle || fight) {
          moves.push({ start: seconds(action.start), end: seconds(action.end), idle, fight });
        }
      }
    }
    // A skill that drives the weapon's Animator and never says whether it shows has the weapon
    // in play while the drive lasts: laevat's skill in her ultimate swings the ultimate sword it
    // animates, a cast that names the weapon's visibility nowhere
    if (visibility.length === 0) {
      for (const { start, end } of animations) {
        visibility.push({ start, visible: true });
        const driven = animations.some((other) => other.start <= end && end < other.end);
        if (!driven) visibility.push({ start: end, visible: false });
      }
    }
    if (visibility.length > 0 || animations.length > 0 || moves.length > 0) {
      // Stable: actions of one frame keep their timeline order, the last one holding
      visibility.sort((a, b) => a.start - b.start);
      moves.sort((a, b) => a.start - b.start);
      bySkill.set(skillId, { visibility, animations, mounts: moves });
    }
  }
  return bySkill;
}
