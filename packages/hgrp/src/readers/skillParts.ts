import type { SkillPart, SkillPartWindow } from '@ecs/components/rendering/SkillPartsComponent';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type {
  HGRPBattle,
  HGRPCondition,
  HGRPEffect,
  HGRPSkillAction,
  HGRPTarget,
} from '../formats/battle';
import { Skips } from './context';
import { SELF_TARGETS } from './effectActions';

/** An effect a buff that holds mesh groups plays on the caster, over seconds of the skill. */
export interface HGRPPartEffect {
  effect: HGRPEffect;
  start: number;
  end: number;
}

/**
 * The mesh groups a character's skills switch, the switches of each skill and the effects the
 * groups appear and leave in.
 */
export interface HGRPSkillParts {
  parts: SkillPart[];
  bySkill: Map<string, SkillPartWindow[]>;
  effects: Map<string, HGRPPartEffect[]>;
}

// One switch of a mesh group as the file names it: the group by its id
type Switch = Omit<SkillPartWindow, 'part'> & { group: number };
// The effects of a buff that holds `groups`, played while it does
type Played = HGRPPartEffect & { groups: number[] };

const own = (target: HGRPTarget) =>
  (SELF_TARGETS.character as readonly string[]).includes(target.kind);

/**
 * The mesh groups of `model` the skills' timelines show and hide on the character that casts
 * them, by skill, in seconds (SkillPartsComponent): a switch on the timeline itself, and the
 * switches of a buff the timeline holds for the length of an action, which linger for as long as
 * the buffs it leaves on finishing keep them; with them the effects those buffs play on the
 * caster for as long as they are on. A group rests as the opposite of what its switches
 * set; one the file both shows and hides, a switch on anything but the caster and a buff that
 * outlasts its action are left out and counted.
 */
export function skillParts(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
  model: GLTFModel,
  skips = new Skips(),
): HGRPSkillParts {
  // How long the buffs `buff` creates as it finishes keep `group` as `show`
  const lingerOf = (buff: string, group: number, show: boolean): number => {
    let seconds = 0;
    for (const next of battle.partBuffs[buff].then) {
      const left = battle.partBuffs[next];
      if (!left || typeof left.seconds !== 'number') continue;
      if (left.parts.some((p) => own(p.target) && p.part === group && p.show === show)) {
        seconds = Math.max(seconds, left.seconds);
      }
    }
    return seconds;
  };
  // What holding `buff` sets, as `group:show` keys
  const setsOf = (buff: string) =>
    new Set(
      (battle.partBuffs[buff]?.parts ?? [])
        .filter((p) => own(p.target))
        .map((p) => `${p.part}:${p.show}`),
    );

  // The effects `buff` plays on the caster from `start` to `end`, for the groups it holds
  const playedBy = (buff: string, start: number, end: number): Played[] => {
    const { parts, effects } = battle.partBuffs[buff];
    const groups = parts.filter((p) => own(p.target)).map((p) => p.part);
    return effects
      .filter((played) => own(played.target) && own(played.source))
      .map(({ effect }) => ({ effect, start, end, groups }));
  };

  const switches = new Map<string, Switch[]>();
  const played = new Map<string, Played[]>();
  for (const skillId of skillIds) {
    const skill = battle.skills[skillId];
    if (!skill) continue;
    const found: Switch[] = [];
    const plays: Played[] = [];
    const seconds = (frame: number) => frame / skill.frameRate;
    const read = (action: HGRPSkillAction, branched: boolean) => {
      if (action.kind === 'showHide' && action.what === 'modelPart') {
        if (!own(action.target)) return;
        if (branched) {
          skips.add('mesh group switch under a branch');
          return;
        }
        found.push({
          start: seconds(action.start),
          end: action.revert ? seconds(action.end) : Infinity,
          group: action.part,
          show: action.show,
          linger: 0,
        });
      }
      if (action.kind !== 'createBuff') return;
      for (const buff of action.buffs) {
        const held = battle.partBuffs[buff];
        if (!held) continue;
        if (branched) {
          skips.add('mesh group buff under a branch');
          continue;
        }
        if (!action.held) {
          skips.add('mesh group buff that outlasts its action');
          continue;
        }
        const end = seconds(action.end);
        plays.push(...playedBy(buff, seconds(action.start), end));
        for (const next of held.then) {
          const left = battle.partBuffs[next];
          if (left && typeof left.seconds === 'number') {
            plays.push(...playedBy(next, end, end + left.seconds));
          }
        }
        for (const part of held.parts) {
          if (!own(part.target)) continue;
          if (!part.revert) {
            skips.add('mesh group switch a buff leaves behind');
            continue;
          }
          found.push({
            start: seconds(action.start),
            end: seconds(action.end),
            group: part.part,
            show: part.show,
            linger: lingerOf(buff, part.part, part.show),
          });
        }
      }
    };
    for (const action of skill.actions) {
      if (action.kind !== 'branch') {
        read(action, false);
        continue;
      }
      // A branch that only asks whether the caster holds a buff, and creates on the side without
      // it buffs that set nothing the asked one does not: the groups stand the same either way
      const asked = heldBuffAsked(action.conditions);
      const without = asked?.then ? action.else : action.then;
      const sets = asked ? setsOf(asked.buff) : undefined;
      for (const inner of [...action.then, ...action.else] as HGRPSkillAction[]) {
        const same =
          sets !== undefined &&
          without.includes(inner) &&
          inner.kind === 'createBuff' &&
          inner.buffs.every((buff) => [...setsOf(buff)].every((key) => sets.has(key)));
        read(inner, !same);
      }
    }
    if (found.length) switches.set(skillId, found);
    if (plays.length) played.set(skillId, plays);
  }

  // Every way the file sets each group: its timeline switches and every buff's
  const ways = new Map<number, Set<boolean>>();
  const way = (group: number, show: boolean) =>
    ways.set(group, (ways.get(group) ?? new Set()).add(show));
  for (const found of switches.values()) for (const s of found) way(s.group, s.show);
  for (const buff of Object.values(battle.partBuffs)) {
    for (const part of buff.parts) way(part.part, part.show);
  }

  const parts: SkillPart[] = [];
  const index = new Map<number, number>();
  for (const group of new Set(
    [...switches.values()].flatMap((found) => found.map((s) => s.group)),
  )) {
    const shows = ways.get(group)!;
    if (shows.size > 1) {
      skips.add(`mesh group ${group} is both shown and hidden`);
      continue;
    }
    const nodes = battle.modelParts[group] ?? [];
    const instances = model.instances.flatMap((instance, i) =>
      nodes.includes(model.nodes?.[instance.node]?.name ?? '') ? [i] : [],
    );
    if (instances.length === 0) {
      skips.add(`mesh group ${group} has no mesh in the model`);
      continue;
    }
    index.set(group, parts.length);
    parts.push({ instances, shown: !shows.has(true) });
  }

  const bySkill = new Map<string, SkillPartWindow[]>();
  for (const [skillId, found] of switches) {
    const windows = found.flatMap(({ group, ...window }) => {
      const part = index.get(group);
      return part === undefined ? [] : [{ ...window, part }];
    });
    if (windows.length) bySkill.set(skillId, windows);
  }
  // An effect is its groups' own: without a group of its buff's on the model it has nothing to show
  const effects = new Map<string, HGRPPartEffect[]>();
  for (const [skillId, plays] of played) {
    const kept = plays
      .filter(({ groups }) => groups.some((group) => index.has(group)))
      .map(({ groups: _, ...effect }) => effect);
    if (kept.length) effects.set(skillId, kept);
  }
  return { parts, bySkill, effects };
}

// The buff `conditions` only ask the caster to hold, and whether `then` is the side holding it
function heldBuffAsked(
  conditions: readonly HGRPCondition[],
): { buff: string; then: boolean } | undefined {
  if (conditions.length !== 1) return undefined;
  const [condition] = conditions;
  if (
    condition.kind !== 'buffStack' ||
    !own(condition.of) ||
    condition.buffs.length !== 1 ||
    condition.tags.length !== 0
  ) {
    return undefined;
  }
  const [buff] = condition.buffs;
  if (condition.compare === 'ge' && condition.value === 1) return { buff, then: true };
  if (condition.compare === 'eq' && condition.value === 0) return { buff, then: false };
  return undefined;
}
