import type {
  SkillVisibilityScope,
  SkillVisibilityWindow,
} from '@ecs/components/rendering/SkillVisibilityComponent';
import type { HGRPBattle, HGRPSkillAction } from '../formats/battle';
import { Skips, targetName } from './context';
import { SELF_TARGETS } from './effectActions';

// ShowHideActorAction's ShowHideType in SkillVisibilityComponent's terms: AllBattle hides what
// All does (the battle mask of the same renderers)
const SCOPES: Partial<
  Record<NonNullable<Extract<HGRPSkillAction, { kind: 'showHide' }>['what']>, SkillVisibilityScope>
> = {
  all: 'all',
  allBattle: 'all',
  model: 'model',
  effects: 'effects',
};

/**
 * The shows and hides the skills' timelines put on the character that casts them, by skill, in
 * seconds (SkillVisibilityComponent). One that targets anything but the caster is left out and
 * counted; one that switches a mesh group of its model is skillParts'.
 */
export function skillVisibility(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
  skips = new Skips(),
): Map<string, SkillVisibilityWindow[]> {
  const bySkill = new Map<string, SkillVisibilityWindow[]>();
  for (const skillId of skillIds) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const windows: SkillVisibilityWindow[] = [];
    for (const action of skill.actions) {
      if (action.kind !== 'showHide' || action.what === 'modelPart') continue;
      if (!(SELF_TARGETS.character as readonly string[]).includes(action.target.kind)) {
        skips.add(`show / hide targets ${targetName(action.target)}, not the caster`);
        continue;
      }
      const scope = action.what === null ? undefined : SCOPES[action.what];
      if (!scope) {
        skips.add(`show / hide of ${action.what ?? 'an unknown kind'}`);
        continue;
      }
      windows.push({
        start: action.start / skill.frameRate,
        end: action.revert ? action.end / skill.frameRate : Infinity,
        scope,
        show: action.show,
      });
    }
    if (windows.length) bySkill.set(skillId, windows);
  }
  return bySkill;
}
