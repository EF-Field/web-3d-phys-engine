import type { TimeDilationWindow } from '@ecs/components/combat/TimeDilationComponent';
import type { HGRPBattle, HGRPCurve, HGRPTarget } from '../formats/battle';
import { curveOf, SkillValues, Skips, targetName } from './context';
import { SELF_TARGETS } from './effectActions';

const isCaster = (target: HGRPTarget) =>
  (SELF_TARGETS.character as readonly string[]).includes(target.kind);

/**
 * The time dilations the skills' timelines set off on the character that casts them, by skill,
 * in seconds (TimeDilationComponent): their slow motions (TimeDilationAction) and the hit stops
 * on the attacker (HitStopAction). What the viewer cannot stand for is left out and counted: a
 * curve named in the game's global curve table, which the set does not carry; a dilation of
 * entities other than the caster (a hit stop's targets, the entities a search finds); a
 * duration set at run time.
 */
export function skillTimeDilations(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
  skips = new Skips(),
): Map<string, TimeDilationWindow[]> {
  const bySkill = new Map<string, TimeDilationWindow[]>();
  const curve = (raw: HGRPCurve | null, key: string | null, name: string) => {
    if (!raw)
      return skips.add(`${name} curve ${key ?? '(none)'} of the global table (not exported)`);
    const read = curveOf(raw, name);
    return typeof read === 'string' ? skips.add(read) : read;
  };
  for (const skillId of skillIds) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const values = new SkillValues(skill);
    const windows: TimeDilationWindow[] = [];
    for (const action of skill.actions) {
      const start = values.seconds(action.start);
      const end = values.seconds(action.end);
      if (action.kind === 'timeDilation') {
        const duration = values.of(action.duration);
        if (duration === undefined) {
          skips.add('time dilation duration set at run time');
          continue;
        }
        if (action.layer === 'entity' && !action.affect.some(isCaster)) {
          skips.add(`time dilation of ${action.affect.map(targetName).join(', ') || 'no one'}`);
          continue;
        }
        if (action.layer === null) {
          skips.add('time dilation on an unknown layer');
          continue;
        }
        const scale = curve(action.curve, action.curveKey, 'time dilation');
        if (!scale) continue;
        windows.push({
          start,
          end,
          duration,
          curve: scale,
          layer: action.layer === 'global' ? 'global' : 'self',
          sparesCaster: action.ignore.some(isCaster),
          finishesWithAction: action.finishByAction,
        });
      } else if (action.kind === 'hitStop') {
        if (action.affect === 'target' || !isCaster(action.attacker)) {
          skips.add('hit stop on the targets alone');
          continue;
        }
        const scale = curve(action.curve, action.curveKey, 'hit stop');
        if (!scale) continue;
        windows.push({
          start,
          end,
          duration: action.duration,
          curve: scale,
          layer: 'self',
          sparesCaster: false,
          finishesWithAction: false,
        });
      }
    }
    if (windows.length) bySkill.set(skillId, windows);
  }
  return bySkill;
}
