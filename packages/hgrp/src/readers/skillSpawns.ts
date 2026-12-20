import { quat, type ReadonlyVec3 } from 'gl-matrix';
import type {
  BezierMidPoint,
  ProjectileMotion,
  ProjectileTemplate,
  SkillCondition,
  SkillSpawnAction,
  SkillSpawnAnchor,
  SkillSpawnDirection,
  SkillSpawnFollow,
  SkillSpawnLibrary,
  SkillSpawnPoint,
  SkillTargetFinder,
} from '@ecs/components/combat/SkillSpawnsComponent';
import type {
  LoadedSkillEffect,
  SkillEffectAction,
  SkillEffectMount,
} from '@ecs/components/rendering/SkillEffectsComponent';
import type {
  HGRPAbilityEntity,
  HGRPBattle,
  HGRPBezierPoint,
  HGRPCondition,
  HGRPDirection,
  HGRPEffect,
  HGRPLaunchPoint,
  HGRPSearch,
  HGRPSkillAction,
  HGRPTarget,
  HGRPTimelineAction,
  HGRPValue,
} from '../formats/battle';
import { hitShapeOf } from './combat';
import type { HGRPEntityLibraryFile } from '../formats/entities';
import { animatorParamWrite } from './animator';
import { CameraImpulseReader } from './cameraImpulse';
import {
  curveOf,
  type HGRPMounts,
  keyOf,
  ROOT_MOUNTS,
  type Skip,
  Skips,
  SkillValues,
  targetName,
} from './context';
import { EffectActionReader, SELF_TARGETS } from './effectActions';

// What a controlled character's skills bring into the world besides their effects
// (`<actor>/battle.json`): the ability entities their spawn actions bear and the projectiles
// their launches launch, read into SkillSpawnSystem's terms (SkillSpawnsComponent), with what
// those cast in turn — their skills' effects and spawns, a projectile's main and launch
// effects — in the library the whole chain shares.
//
// A spawned entity shows the model the entity library (`_entities/`) gives it, which its skills'
// Animator writes drive; their effects still stand on its root, and an action that mounts
// anything else on it is left out. Whatever the viewer
// cannot stand for (a target it has no entity for, a value from a blackboard, a move it does not
// simulate, ...) is left out and counted by reason, never guessed.

// The skill a projectile casts while it flies: its main and launch effects
const projectileSkill = (id: string) => `projectile:${id}`;

/** A character's spawn actions and the library of what they spawn. */
export interface HGRPSkillSpawns {
  bySkill: Map<string, SkillSpawnAction[]>;
  aims: Map<string, ReadonlyVec3>;
  library: SkillSpawnLibrary;
  // The entity library's model each spawned entity shows, by entity id; whoever loads them
  // fills `library.models`
  entityModels: Map<string, string>;
}

type Host = 'character' | 'spawned';
type Action<K extends HGRPSkillAction['kind']> = Extract<HGRPSkillAction, { kind: K }>;

/**
 * Reads the spawn actions of `skills` (the skills `character`'s actions cast) on a character
 * whose MountPoints are `mounts`, and everything they spawn, transitively. `loaded` is the
 * effect map the library shares (filled by whoever loads the effects); the names it needs are
 * those of `library.effects`.
 */
export function resolveHGRPSkillSpawns(
  battle: HGRPBattle,
  skills: Iterable<string>,
  mounts: HGRPMounts,
  loaded: Map<string, LoadedSkillEffect>,
  entities?: HGRPEntityLibraryFile,
): { spawns: HGRPSkillSpawns; skips: Skips } {
  const reader = new SpawnReader(battle, mounts, entities);
  const bySkill = new Map<string, SkillSpawnAction[]>();
  const aims = new Map<string, ReadonlyVec3>();
  for (const id of skills) {
    const skill = battle.skills[id];
    if (!skill) continue;
    const actions = reader.readSkill(id, 'character');
    if (actions.length > 0) bySkill.set(id, actions);
    if (skill.dummyAim) aims.set(id, skill.dummyAim);
  }
  const library = reader.resolveSpawned(loaded);
  return {
    spawns: { bySkill, aims, library, entityModels: reader.entityModels },
    skips: reader.skips,
  };
}

class SpawnReader {
  readonly skips = new Skips();
  readonly entityModels = new Map<string, string>();
  // The model of the entity casting each queued skill, and the skill being read
  private readonly skillModels = new Map<string, string>();
  private reading: string | undefined;
  private readonly effects: EffectActionReader;
  // Skills spawned hosts cast, waiting to be read, and those read
  private readonly pending: string[] = [];
  private readonly queued = new Set<string>();
  private readonly projectiles = new Map<string, ProjectileTemplate | Skip>();
  // The skills projectiles cast as they land, and where what is heard of each goes
  private readonly landings: { skill: string; into: SkillSpawnAction[] }[] = [];
  // The hit box searches of the skill being read, in its order
  private searches: Extract<HGRPTimelineAction, { kind: 'findTarget' }>[] = [];
  private readonly projectileEffects = new Map<string, SkillEffectAction[]>();
  // The skills of the entities that stand for effects played on a target point, and how long
  private readonly pointEffects = new Map<string, SkillEffectAction[]>();
  private readonly pointDurations = new Map<string, number>();
  // By skill, the values its casts start with: the blackboard keys its own actions write
  private readonly values = new Map<string, Map<string, number>>();
  private readonly impulses: CameraImpulseReader;
  // The context keys the skill being read keeps the entities it spawns under
  private spawnedKeys = new Set<string>();
  // How deep the action being read sits in runtime branches
  private inBranch = 0;
  // The numbers of the skill whose actions are being read, and the keys its actions write
  private skillValues: SkillValues | undefined;
  private written = new Map<string, number>();

  constructor(
    private readonly battle: HGRPBattle,
    private readonly characterMounts: HGRPMounts,
    private readonly entities: HGRPEntityLibraryFile | undefined,
  ) {
    this.effects = new EffectActionReader(ROOT_MOUNTS, SELF_TARGETS.spawned, this.skips);
    this.impulses = new CameraImpulseReader(battle);
  }

  readSkill(id: string, host: Host): SkillSpawnAction[] {
    const skill = this.battle.skills[id];
    if (!skill) return [];
    this.reading = id;
    this.skillValues = new SkillValues(skill);
    // A key every write of which is read: one written at run time otherwise keeps its value
    // a run-time one
    const written = new Map<string, number>();
    const unread = new Set<string>();
    this.spawnedKeys = new Set();
    this.searches = [];
    const visit = (action: HGRPTimelineAction) => {
      if (action.kind === 'spawn' && action.keptAs) this.spawnedKeys.add(action.keptAs);
      if (action.kind === 'findTarget' && action.search.finder.kind === 'hitBox') {
        this.searches.push(action);
      }
      if (action.kind === 'setValue') {
        if (typeof this.setValueOperand(action) === 'string') unread.add(action.key);
        written.set(action.key, skill.blackboard[action.key]?.value ?? 0);
      } else if (action.kind === 'branch') {
        action.then.forEach(visit);
        action.else.forEach(visit);
      }
    };
    skill.actions.forEach(visit);
    for (const key of unread) written.delete(key);
    this.written = written;
    if (written.size > 0) this.values.set(id, written);
    const actions = skill.actions.flatMap((action) => {
      const read = this.read(action, skill.frameRate, host);
      return read ? [read] : [];
    });
    // An effect on an entity born on the same frame, which the timeline may list later
    const worn = (action: SkillSpawnAction) => action.kind === 'wear';
    return this.withoutUnfilledContexts([
      ...actions.filter((action) => !worn(action)),
      ...actions.filter(worn),
    ]);
  }

  // A cast's context starts empty and only its own finds and keeps fill it, so an action standing
  // on a key none of them writes (its search left out, or one a caster hands down) can never run;
  // likewise a find centered there. Dropped until what is left writes every key it stands on.
  private withoutUnfilledContexts(actions: SkillSpawnAction[]): SkillSpawnAction[] {
    for (;;) {
      const written = new Set<string>();
      const collect = (action: SkillSpawnAction) => {
        if (action.kind === 'find' || action.kind === 'keep') written.add(action.key);
        if (action.kind === 'entity' && action.key !== undefined) written.add(action.key);
        if (action.kind === 'branch') [...action.then, ...action.else].forEach(collect);
      };
      actions.forEach(collect);
      let dropped = false;
      const keep = (list: readonly SkillSpawnAction[]): SkillSpawnAction[] =>
        list.flatMap((action): SkillSpawnAction[] => {
          if (action.kind === 'branch') {
            return [{ ...action, then: keep(action.then), else: keep(action.else) }];
          }
          const unfilled = standsOn(action).find((key) => !written.has(key));
          if (unfilled === undefined) return [action];
          dropped = true;
          this.skips.add('stands on a context no read action of its cast fills');
          return [];
        });
      actions = keep(actions);
      if (!dropped) return actions;
    }
  }

  // The library: what every queued skill does on a spawned host, read until no more are queued
  resolveSpawned(loaded: Map<string, LoadedSkillEffect>): SkillSpawnLibrary {
    const spawns = new Map<string, SkillSpawnAction[]>();
    const effects = new Map<string, SkillEffectAction[]>();
    const durations = new Map<string, number>();
    while (this.pending.length > 0 || this.landings.length > 0) {
      const landing = this.landings.pop();
      if (landing) {
        landing.into.push(...heardOf(this.readSkill(landing.skill, 'spawned')));
        continue;
      }
      const id = this.pending.pop()!;
      const skill = this.battle.skills[id];
      if (!skill) {
        this.skips.add('a spawned skill not in battle.json');
        continue;
      }
      durations.set(id, skill.durationFrame / skill.frameRate);
      spawns.set(id, this.readSkill(id, 'spawned'));
      effects.set(
        id,
        skill.actions.flatMap((action) => {
          const read =
            action.kind === 'effect' ? this.effects.read(action, skill.frameRate) : undefined;
          return read ? [read] : [];
        }),
      );
    }
    // The projectiles, those launched by the character's skills and by the queued ones, and
    // the effects on target points
    for (const [skill, actions] of this.projectileEffects) effects.set(skill, actions);
    for (const [skill, actions] of this.pointEffects) effects.set(skill, actions);
    for (const [skill, duration] of this.pointDurations) durations.set(skill, duration);
    return {
      spawns,
      effects,
      loaded,
      rendererVfx: new Map(),
      durations,
      models: new Map(),
      values: this.values,
    };
  }

  private queue(skill: string): void {
    if (this.queued.has(skill)) return;
    this.queued.add(skill);
    this.pending.push(skill);
  }

  private read(
    action: HGRPSkillAction,
    frameRate: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const start = action.start / frameRate;
    switch (action.kind) {
      case 'spawn':
        return this.spawn(action, frameRate, start, host);
      case 'projectile':
        return this.launch(action, start, host);
      case 'finishOwner': {
        const { of } = action;
        if (of.kind !== 'owner' && of.kind !== 'context') {
          return this.skips.add(`finishes ${targetName(of)}`);
        }
        return { kind: 'finish', start, of: anchorOf(of)! };
      }
      case 'findTarget':
        return this.find(action.key, action.search, start);
      case 'convertTarget':
        return this.convert(action, start);
      case 'branch':
        return this.branch(action, frameRate, host, start);
      case 'setValue':
        return this.setValue(action, start);
      case 'cameraImpulse':
        return this.shake(action, start, host);
      case 'effect':
        return this.pointEffect(action, frameRate, start);
      case 'sound': {
        const { event, stopFade, interrupt, interruptFade } = action;
        const at = anchorOf(action.target);
        if (!at) return this.skips.add(`a sound on ${targetName(action.target)}`);
        const end = action.end / frameRate;
        return { kind: 'sound', start, end, event, at, stopFade, interrupt, interruptFade };
      }
      case 'voice': {
        const { trigger, interrupt } = action;
        if (action.target.kind !== 'owner') {
          return this.skips.add(`a line of ${targetName(action.target)}`);
        }
        return { kind: 'voice', start, trigger, interrupt };
      }
      case 'damage':
        return this.hit(action, start);
      case 'animatorParam': {
        const model = this.reading && this.skillModels.get(this.reading);
        const animator = model ? this.entities?.models[model]?.animator : undefined;
        if (!animator) return this.skips.add('an Animator write on a host showing no model');
        const set = animatorParamWrite(animator, action.set, (message) => this.skips.add(message));
        return set && { kind: 'animator', start, set };
      }
      default:
        return undefined;
    }
  }

  // What is heard of a hit: on its target, or on whatever its hit box reaches. The viewer's own
  // search for bodies stands for the hit box's, which finds entities of the other side
  private hit(action: Action<'damage'>, start: number): SkillSpawnAction | undefined {
    const { target, sounds } = action;
    if (sounds.length === 0) return undefined;
    let search: HGRPSearch | undefined;
    if (target.kind === 'search') search = target.search;
    else if (target.kind === 'context') {
      const found = this.searches.filter(
        ({ key, start: from }) => key === target.key && from <= action.start,
      );
      search = found.at(-1)?.search;
    } else {
      const around = anchorOf(target);
      if (!around) return this.skips.add(`a hit on ${targetName(target)}`);
      return { kind: 'hit', start, sounds, shapes: undefined, around };
    }
    if (search?.finder.kind === 'mainTarget') {
      return { kind: 'hit', start, sounds, shapes: undefined, around: 'target' };
    }
    if (search?.finder.kind !== 'hitBox') return this.skips.add('a hit on what no hit box finds');
    const { shapes } = search.finder;
    // All about the caster's root, or all about what the search is centered on
    const [{ positionRef }] = shapes;
    const around = positionRef === 0 ? 'owner' : anchorOf(search.center);
    const placed = shapes.every(
      (shape) => shape.positionRef === positionRef && shape.positionMount === 'None',
    );
    if (!placed || positionRef > 1 || !around) return this.skips.add('a hit box on a mount');
    const volumes = shapes.flatMap((shape) => hitShapeOf(shape) ?? []);
    if (volumes.length === 0) return this.skips.add('a hit box sized at run time');
    return { kind: 'hit', start, sounds, shapes: volumes, around };
  }

  // A camera impulse: a 2D shake shakes the view wherever the camera is; another starts at the
  // host's mount point
  private shake(
    action: Action<'cameraImpulse'>,
    start: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const impulse = this.impulses.read(action);
    if (typeof impulse === 'string') return this.skips.add(impulse);
    if (action.shake2D) return { kind: 'shake', start, impulse, at: 'view' };
    const found = this.mountsOf('owner', host).mount(action.mount);
    if (typeof found === 'string') return this.skips.add(`a camera impulse from ${found}`);
    return {
      kind: 'shake',
      start,
      impulse,
      at: {
        anchor: 'owner',
        mount: found,
        offset: action.offset,
        offsetIn: { kind: 'mount' },
        grounded: false,
      },
    };
  }

  // An effect following an entity the cast spawned is worn by its renderers (its particles are
  // not drawn). Any other is played on a target point rather than on the host (the cast's target
  // or a context target): an entity stands at the point for as long as the effect plays, the
  // effect on its root. An effect on the host inside a branch the runtime decides is left out:
  // SkillEffectSystem plays the host's timeline, which has no branches.
  private pointEffect(
    action: Action<'effect'>,
    frameRate: number,
    start: number,
  ): SkillSpawnAction | undefined {
    const { target, source, effect } = action;
    if (target.kind !== 'target' && target.kind !== 'context') {
      if (this.inBranch > 0) this.skips.add('an effect on the host inside a runtime branch');
      return undefined;
    }
    if (source.kind !== 'owner' && source.kind !== 'source') {
      return this.skips.add(`an effect from ${targetName(source)}`);
    }
    if (!effect.name) return this.skips.add('no effect name');
    const anchor = anchorOf(target)!;
    const onSpawned = target.kind === 'context' && this.spawnedKeys.has(target.key);
    if (onSpawned && effect.move === 'followTarget') {
      return {
        kind: 'wear',
        start,
        end: effect.release.byAction ? action.end / frameRate : undefined,
        effect: effect.name,
        on: anchor,
      };
    }
    if (effect.move !== 'stationary') return this.skips.add('an effect following a target point');
    // A point has no rotation: the effect looks along world +z unless it looks from its source
    let facing: SkillSpawnDirection;
    switch (effect.direction) {
      case 'target':
        facing = { kind: 'world' };
        break;
      case 'sourceToTarget':
        facing = { kind: 'between', from: 'source', to: anchor };
        break;
      case 'targetToSource':
        facing = { kind: 'between', from: anchor, to: 'source' };
        break;
      default:
        return this.skips.add(`an effect on a point looking ${effect.direction}`);
    }
    const duration = (action.end - action.start) / frameRate;
    const read = this.effects.readEffect({ ...effect, grounded: false }, 0, duration);
    if (!read) return undefined;
    const key = target.kind === 'context' ? target.key : '';
    const skill = `effect:${effect.name}@${key}:${action.start}`;
    this.pointEffects.set(skill, [
      { ...read, placement: { ...read.placement, direction: 'rotationMount' } },
    ]);
    this.pointDurations.set(skill, duration);
    return {
      kind: 'entity',
      start,
      entity: { id: skill, lifetime: duration, tags: [] },
      skill,
      at: {
        anchor,
        mount: undefined,
        offset: [0, 0, 0],
        offsetIn: { kind: 'world' },
        grounded: effect.grounded,
      },
      facing,
      clampToXZ: true,
      rotationOffset: quat.create(),
    };
  }

  // A blackboard write on a key of the skill's own blackboard, by a value the skill data sets
  private setValue(action: Action<'setValue'>, start: number): SkillSpawnAction | undefined {
    const operand = this.setValueOperand(action);
    if (typeof operand === 'string') return this.skips.add(operand);
    if (!this.written.has(action.key)) return undefined;
    return { kind: 'value', start, key: action.key, operation: action.operation!, operand };
  }

  // A blackboard write's operand, or why it cannot be had
  private setValueOperand(action: Action<'setValue'>): number | Skip {
    if (!action.operation) return 'a blackboard operation the cook does not name';
    if (action.computed) return 'a blackboard value computed from a target';
    return this.valueOf(action.value) ?? 'a blackboard value set from a run-time one';
  }

  // A value of an action, or of the skill's blackboard when it names a key whose value the
  // skill data sets; undefined when it is set at run time
  private valueOf(value: HGRPValue): number | undefined {
    return this.skillValues!.of(value);
  }

  // A branch: its conditions on the runtime's state, its sides read; a condition decided by
  // who the host is picks a side here
  private branch(
    action: Extract<HGRPTimelineAction, { kind: 'branch' }>,
    frameRate: number,
    host: Host,
    start: number,
  ): SkillSpawnAction | undefined {
    const when: SkillCondition[] = [];
    let decided: boolean | undefined;
    for (const condition of action.conditions) {
      const read = this.condition(condition, host);
      if (typeof read === 'string') return this.skips.add(`branch on ${read}`);
      if (typeof read === 'boolean') decided = (decided ?? true) && read;
      else when.push(read);
    }
    this.inBranch++;
    const side = (actions: HGRPTimelineAction[]) =>
      actions.flatMap((inner) => {
        const read = this.read(inner, frameRate, host);
        return read ? [read] : [];
      });
    const then = decided === false ? [] : side(action.then);
    const otherwise = decided === false || when.length > 0 ? side(action.else) : [];
    this.inBranch--;
    if (decided === false) {
      return otherwise.length > 0
        ? { kind: 'branch', start, when: [], then: otherwise, else: [] }
        : undefined;
    }
    if (then.length === 0 && otherwise.length === 0) return undefined;
    return { kind: 'branch', start, when, then, else: otherwise };
  }

  // A branch condition: one the runtime decides, one decided here, or why it cannot be had
  private condition(condition: HGRPCondition, host: Host): SkillCondition | boolean | Skip {
    switch (condition.kind) {
      case 'entityCount': {
        if (condition.hittable) return 'hittable targets';
        const compare = compareOf(condition.compare);
        if (!compare) return `compare ${condition.compare}`;
        const of = this.counted(condition.of);
        if (typeof of === 'string') return of;
        return { of, compare, than: condition.than };
      }
      case 'compare': {
        // Decided here when both sides are values the skill data sets
        const a = this.valueOf(condition.a);
        const b = this.valueOf(condition.b);
        const compare = compareOf(condition.compare);
        if (!compare) return `compare ${condition.compare}`;
        // A value of the character's blackboard, which a spawned entity is handed on its birth
        // (assignEntityBlackboard): the runtime reads it on the character
        const key = keyOf(condition.a);
        if (key && key in this.battle.entityBlackboard && b !== undefined) {
          return { blackboard: key, compare, than: b };
        }
        // A value the skill's own actions write: the runtime reads it on the cast
        if (key && this.written.has(key) && b !== undefined) {
          return { value: key, compare, than: b };
        }
        if (a === undefined || b === undefined) return 'a value set at run time';
        return compareValues(a, compare, b);
      }
      case 'distance': {
        if (condition.targetRadius) return 'a distance to a target radius';
        if (condition.hittable) return 'a distance to hittable objects';
        const from = anchorOf(condition.from);
        const to = anchorOf(condition.to);
        if (!from) return `a distance from ${targetName(condition.from)}`;
        if (!to) return `a distance to ${targetName(condition.to)}`;
        return {
          distance: { from, to },
          compare: condition.lessThan ? 'lt' : 'ge',
          than: condition.distance,
        };
      }
      case 'mainCharacter': {
        // As the cook decides it (MAIN_CHARACTER_SOURCES in hgrp-cook battle)
        const { of } = condition;
        if (of.kind === 'source' || of.kind === 'mainCharacter') return true;
        if (of.kind === 'owner') return host === 'character';
        return `main character ${targetName(of)}`;
      }
      default:
        return condition.kind === 'other' ? condition.name : condition.kind;
    }
  }

  // What an entity count counts
  private counted(target: HGRPTarget): Extract<SkillCondition, { of: unknown }>['of'] | Skip {
    if (target.kind === 'search') {
      const finder = this.finder(target.search, anchorOf(target.search.owner));
      return typeof finder === 'string' ? finder : { kind: 'find', finder };
    }
    const anchor = anchorOf(target);
    return anchor ? { kind: 'anchor', anchor } : `count of ${targetName(target)}`;
  }

  // A direction from `source` to `target` (or between those it names in their place), or why
  // it cannot be had
  private direction(
    direction: HGRPDirection,
    source: SkillSpawnAnchor,
    target: SkillSpawnAnchor,
  ): SkillSpawnDirection | Skip {
    if (direction.betweenMounts) return 'a direction between mounts';
    let from = source;
    let to = target;
    if (direction.between) {
      const a = anchorOf(direction.between.from);
      const b = anchorOf(direction.between.to);
      if (!a || !b) return 'a direction between searched targets';
      from = a;
      to = b;
    }
    if (direction.invert) [from, to] = [to, from];
    const read = selectorDirection(direction.type, from, to);
    if (!read) return `a direction ${direction.type}`;
    if (direction.invert && read.kind !== 'between') return `an inverted ${direction.type}`;
    return read;
  }

  // A search whose targets are kept under `key`
  private find(key: string, search: HGRPSearch, start: number): SkillSpawnAction | undefined {
    // The mount None is the entity's root, where a center with no mount stands too
    if (search.centerMount !== null && search.centerMount !== 'None') {
      return this.skips.add('find around a mount of its center');
    }
    const center = anchorOf(search.center);
    const owner = anchorOf(search.owner);
    const finder = this.finder(search, owner);
    if (typeof finder === 'string') return this.skips.add(finder);
    const target = anchorOf(search.target);
    if (!center || !owner || !target) return this.skips.add('find on a current target');
    const direction = this.direction(search.direction, owner, target);
    if (typeof direction === 'string') return this.skips.add(direction);
    return {
      kind: 'find',
      start,
      key,
      center,
      grounded: search.centerToGround,
      direction,
      finder,
    };
  }

  // Targets kept under a key, as they are or as the places they stand at
  private convert(action: Action<'convertTarget'>, start: number): SkillSpawnAction | undefined {
    if (!action.keeps && !action.toPosition) return this.skips.add('converted targets');
    const { from } = action;
    if (from.kind === 'search') {
      if (action.toPosition) return this.skips.add('searched targets turned into places');
      return this.find(action.key, from.search, start);
    }
    const anchor = anchorOf(from);
    if (!anchor) return this.skips.add(`keeps ${targetName(from)}`);
    return { kind: 'keep', start, key: action.key, from: anchor, placed: action.toPosition };
  }

  // A selector's finder in SkillSpawnSystem's terms; validators and post-processors are kept
  // only where they say what the finder is. `owner` is the selector's owner.
  private finder(
    search: HGRPSearch,
    owner: SkillSpawnAnchor | undefined,
  ): SkillTargetFinder | Skip {
    const { finder, validators, postProcessors } = search;
    const filtered = validators.length > 0 || postProcessors.length > 0;
    switch (finder.kind) {
      case 'fixedPoint':
        if (finder.snapToNavmesh) return 'a fixed point snapped to the navmesh';
        if (filtered) return 'a fixed point filtered';
        return { kind: 'point', offset: finder.offset, rotation: finder.rotation };
      case 'team':
        if (
          validators.length === 1 &&
          validators[0].kind === 'mainCharacter' &&
          postProcessors.length === 0
        ) {
          return { kind: 'mainCharacter' };
        }
        return 'the squad, filtered';
      case 'mainTarget':
      case 'allEnemies':
        return filtered ? 'enemies, filtered' : { kind: 'hostile' };
      case 'hitBox':
        if (finder.faction !== 'anti') return 'allies in a hit box';
        return { kind: 'hostile' };
      case 'spawned': {
        if (finder.objects.length !== 1 || finder.objects[0] !== 'abilityEntity') {
          return `spawned objects of type ${finder.objects.join(' | ')}`;
        }
        if (postProcessors.length > 0) return 'spawned entities, post-processed';
        if (!owner) return 'entities spawned by a current target';
        const tags: number[] = [];
        for (const validator of validators) {
          if (validator.kind !== 'tags') {
            const name = validator.kind === 'other' ? validator.name : validator.kind;
            return `spawned entities filtered by ${name}`;
          }
          // The query type is not exported; type 0 over one tag can only ask that the entity
          // carry it, whether it means any or all
          if (validator.queryType !== 0 || validator.tags.length !== 1) {
            return 'spawned entities by a tag query';
          }
          tags.push(validator.tags[0]);
        }
        return { kind: 'spawned', by: owner, tags };
      }
      case 'none':
        return 'a missing finder';
      case 'other':
        return `a ${finder.name} finder`;
    }
  }

  // An ability entity born
  private spawn(
    action: Action<'spawn'>,
    frameRate: number,
    start: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const template = this.battle.abilityEntities[action.entity];
    if (!template) return this.skips.add('ability entity template not in the export');
    if (typeof template.lifetime === 'object') {
      return this.skips.add('entity lifetime from a blackboard');
    }
    let lifetime = template.lifetime === 'endless' ? Infinity : template.lifetime;
    if (action.lifetime !== null) {
      const duration = this.valueOf(action.lifetime);
      if (duration === undefined)
        return this.skips.add('entity lifetime from a dynamic blackboard value');
      lifetime = duration;
    }
    if (action.diesWithAction)
      lifetime = Math.min(lifetime, (action.end - action.start) / frameRate);
    if (action.offsetAlongDirection) return this.skips.add('born offset along a direction');
    if (action.onClosestMeshPoint) return this.skips.add('born on the closest mesh point');
    if (action.turnedFromBone) return this.skips.add('born turned from a bone');
    const at = this.bornAt(action, host);
    if (typeof at === 'string') return this.skips.add(at);
    let facing: SkillSpawnDirection;
    if ('direction' in action.facing) {
      // From the action's source to its target
      const direction = this.direction(action.facing.direction, 'source', 'target');
      if (typeof direction === 'string') return this.skips.add(`born facing ${direction}`);
      facing = direction;
    } else {
      switch (action.facing.rotation) {
        case 'default':
          facing = { kind: 'world' };
          break;
        case 'selfToActionOwner':
          facing = { kind: 'toward', anchor: 'owner' };
          break;
        case 'selfToActionSource':
          facing = { kind: 'toward', anchor: 'source' };
          break;
        case 'sourceForward':
        case 'sourceForwardXYZ':
          facing = { kind: 'forward', of: 'source' };
          break;
        case 'cameraForward':
          facing = PLAYER_AIM;
          break;
        default:
          return this.skips.add(`born rotation ${action.facing.rotation}`);
      }
    }

    // TODO(hgrp): laevat E's fireball (abilityentity_chr_0016_laevat_normal_skill,
    // ControlledBySkill with canMove) does not match the reference renders yet, cause not
    // diagnosed: how a ControlledBySkill entity that canMove moves is not known from the data.
    let follows: SkillSpawnFollow | undefined;
    if (template.move === 'followMountPoint') {
      const follow = this.follows(template);
      if (typeof follow === 'string') this.skips.add(`entity follows ${follow} (spawned standing)`);
      else follows = follow;
    } else if (template.move !== 'controlledBySkill') {
      this.skips.add(`entity moves ${template.move} (spawned standing)`);
    }
    const skill = action.skill ?? undefined;
    if (template.hasModel) {
      const shown = this.entities?.entities[action.entity];
      if (!shown) this.skips.add('entity model not in the asset set (spawned without it)');
      else {
        this.entityModels.set(action.entity, shown.model);
        if (skill) this.skillModels.set(skill, shown.model);
      }
    }
    if (skill) this.queue(skill);
    return {
      kind: 'entity',
      start,
      entity: { id: action.entity, lifetime, tags: template.tags, ...(follows ? { follows } : {}) },
      ...(action.keptAs ? { key: action.keptAs } : {}),
      skill,
      at,
      facing,
      clampToXZ:
        action.clampToXZ || ('direction' in action.facing && action.facing.direction.clampToXZ),
      rotationOffset: action.rotationOffset
        ? quat.fromValues(...action.rotationOffset)
        : quat.create(),
    };
  }

  // The source's mount a following entity keeps to, or why it keeps to none the viewer has
  private follows(template: HGRPAbilityEntity): SkillSpawnFollow | Skip {
    const follow = template.follow!;
    // The viewer's main character is the source at the root of the chain
    if (follow.base !== 'source' && follow.base !== 'mainCharacter') return follow.base;
    const mount = this.characterMounts.mount(follow.mount);
    if (typeof mount === 'string') return mount;
    return { mount, rotation: follow.rotation };
  }

  // Where a spawn puts the entity: a target entity's mount plus the offset turned by the mount,
  // a target point plus the offset, or a fixed point found around a center
  private bornAt(action: Action<'spawn'>, host: Host): SkillSpawnPoint | Skip {
    const { at, offset } = action;
    if (at.kind === 'search') {
      const { finder, center, centerToGround } = at.search;
      if (finder.kind !== 'fixedPoint') return 'born at a searched point';
      const [rx, ry, rz] = finder.rotation;
      if (finder.offset.some((v) => v !== 0) || rx || ry || rz) {
        return 'born at a fixed point off its center';
      }
      const anchor = anchorOf(center);
      if (!anchor) return `born around ${targetName(center)}`;
      return {
        anchor,
        mount: undefined,
        offset,
        offsetIn: { kind: 'world' },
        grounded: centerToGround,
      };
    }
    const anchor = anchorOf(at);
    if (!anchor) return `born at ${targetName(at)}`;
    if (typeof anchor === 'object' && action.mount !== 'None' && action.mount !== 'ModelRoot') {
      return `born on a context target's ${action.mount}`;
    }
    if (anchor === 'target' || typeof anchor === 'object') {
      return { anchor, mount: undefined, offset, offsetIn: { kind: 'world' }, grounded: false };
    }
    const mount = this.mountsOf(anchor, host).mount(action.mount);
    if (typeof mount === 'string') return `born on ${mount}`;
    return { anchor, mount, offset, offsetIn: { kind: 'mount' }, grounded: false };
  }

  // A projectile launched
  private launch(
    action: Action<'projectile'>,
    start: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const projectile = this.projectile(action.projectile, this.handed(action.handed), action);
    if (typeof projectile === 'string') return this.skips.add(projectile);
    const { casts } = action;
    if (casts.launch || casts.block) {
      this.skips.add('projectile skills on launch / block not cast');
    }
    if (casts.hit || casts.reach) {
      this.skips.add('projectile skills on hit / reach only heard, not cast');
    }
    if (casts.finish) this.skips.add('projectile skills on finish not cast');
    if (action.from.random || action.to.random) this.skips.add('random emit / hit offset left out');

    // A point searched for at the launch is kept under a name of its own, then launched at
    const searches: SkillSpawnAction[] = [];
    // Null: the search is left out, and says why
    const pointOf = (end: HGRPLaunchPoint, key: string): SkillSpawnPoint | Skip | null => {
      let anchor: SkillSpawnAnchor | undefined;
      if (end.at.kind === 'search') {
        const find = this.find(key, end.at.search, start);
        if (!find) return null;
        searches.push(find);
        anchor = { context: key };
      } else {
        anchor = anchorOf(end.at);
        if (!anchor) return `at ${targetName(end.at)}`;
      }
      return this.launchPoint(anchor, end, host);
    };
    const from = pointOf(action.from, '#launch-from');
    if (from === null) return undefined;
    if (typeof from === 'string') return this.skips.add(`emits ${from}`);
    const to = pointOf(action.to, '#launch-to');
    if (to === null) return undefined;
    if (typeof to === 'string') return this.skips.add(`aims ${to}`);
    const launched: SkillSpawnAction = { kind: 'projectile', start, projectile, from, to };
    if (searches.length === 0) return launched;
    return { kind: 'branch', start, when: [], then: [...searches, launched], else: [] };
  }

  // The values a launch hands its projectile's blackboard, those the skill data sets
  private handed(pairs: Action<'projectile'>['handed']): Map<string, number> {
    const handed = new Map<string, number>();
    for (const pair of pairs) {
      const value = pair.value === null ? undefined : this.valueOf(pair.value);
      if (value !== undefined) handed.set(pair.key, value);
    }
    return handed;
  }

  // A launch's end on its anchor: from the anchor's mount (or a weapon it carries), the fixed
  // offset in the look along its direction type
  private launchPoint(
    anchor: SkillSpawnAnchor,
    end: HGRPLaunchPoint,
    host: Host,
  ): SkillSpawnPoint | Skip {
    const { mount: ref, offset } = end;
    const offsetSet = offset.some((v) => v !== 0);
    if (typeof anchor === 'object' && offsetSet) return 'offset from a context target';
    // The offset goes with a target entity's mount; a target point stands alone
    if (anchor === 'target' || typeof anchor === 'object') {
      if ('weapon' in ref) return 'a weapon of a target';
      return {
        anchor,
        mount: undefined,
        offset: [0, 0, 0],
        offsetIn: { kind: 'world' },
        grounded: false,
      };
    }
    let mount: SkillEffectMount | undefined;
    let weapon: SkillSpawnPoint['weapon'];
    if ('weapon' in ref) {
      weapon = { index: ref.weapon, point: ref.point };
    } else {
      const found = this.mountsOf(anchor, host).mount(ref.point);
      if (typeof found === 'string') return `from ${found}`;
      mount = found;
    }
    const at = { anchor, mount, ...(weapon && { weapon }), grounded: false };
    if (!offsetSet) return { ...at, offset: [0, 0, 0], offsetIn: { kind: 'world' } };
    const along = directionOf(end.along);
    if (!along) return `offset along ${end.along}`;
    return { ...at, offset, offsetIn: { kind: 'look', along } };
  }

  // A projectile template in SkillSpawnSystem's terms, its main and launch effects read as the
  // timeline of the skill it casts; or why it is left out
  private projectile(
    id: string,
    handed: ReadonlyMap<string, number>,
    { hitSkill, reachSkill }: Pick<Action<'projectile'>, 'hitSkill' | 'reachSkill'>,
  ): ProjectileTemplate | Skip {
    const key = `${id}|${hitSkill}|${reachSkill}|${JSON.stringify([...handed].sort())}`;
    const known = this.projectiles.get(key);
    if (known) return known;
    const resolved = this.readProjectile(id, handed, hitSkill, reachSkill);
    this.projectiles.set(key, resolved);
    return resolved;
  }

  // `handed`: the projectile's blackboard values its launch sets, by key
  private readProjectile(
    id: string,
    handed: ReadonlyMap<string, number>,
    hitSkill: string | null,
    reachSkill: string | null,
  ): ProjectileTemplate | Skip {
    const template = this.battle.projectiles[id];
    if (!template) return 'projectile template not in the export';
    if (template.segmented) return 'projectile moves in segments';
    const mode = template.motion;
    if (!mode) return 'projectile has no move mode';
    const values = [mode.speed, template.finishDuration, template.finishDistance, template.radius];
    // A value is the template's, or one its launch hands it
    const num = (value: HGRPValue) => (typeof value === 'number' ? value : handed.get(value.key)!);
    let motion: ProjectileMotion;
    switch (mode.type) {
      case 'straightLine':
        motion = { kind: 'straight' };
        break;
      case 'parabola': {
        const parabola = mode.parabola!;
        if (parabola.by === 'speedAndGravity') {
          values.push(parabola.gravity);
          motion = { kind: 'parabola', by: 'speedAndGravity', gravity: num(parabola.gravity) };
        } else {
          values.push(parabola.travelDuration, parabola.vertexYOffset);
          motion = {
            kind: 'parabola',
            by: 'vertexAndDuration',
            travelDuration: num(parabola.travelDuration),
            vertexYOffset: num(parabola.vertexYOffset),
          };
        }
        break;
      }
      case 'bezier2D':
      case 'bezier3D': {
        const points = mode.bezier;
        if (points.some((point) => point.preset)) return 'projectile curves through a preset point';
        for (const point of points) values.push(...point.ratio, ...point.angle, ...point.radius);
        motion = { kind: 'bezier', mids: points.map((point) => bezierMid(point, num)) };
        break;
      }
      default:
        return `projectile moves ${mode.type}`;
    }
    if (values.some((value) => typeof value === 'object' && !handed.has(value.key))) {
      return 'projectile value from a blackboard its launch does not set';
    }
    const speedCurve = curveOf(mode.speedCurve, `${id} speedCurve`);
    if (typeof speedCurve === 'string') return speedCurve;
    const speedScaleWithDistance = mode.speedScaleWithDistance
      ? curveOf(mode.speedScaleWithDistance, `${id} speedScaleWithDistance`)
      : undefined;
    if (typeof speedScaleWithDistance === 'string') return speedScaleWithDistance;
    if (template.mainEffectsFinishEarly) {
      this.skips.add('projectile main effects finish early (finished with the flight)');
    }
    for (const list of ['reach', 'hit', 'block', 'finish'] as const) {
      if (template.effects[list].length > 0) {
        this.skips.add(`projectile ${list} effects (no target entity to meet)`);
      }
    }
    const skill = projectileSkill(id);
    // The main effects are held while it flies and let go when it finishes (its own finish rule
    // in SkillSpawnSystem); the launch effects play out from the launch
    const held = { byAction: false, interruptTime: 0, unpackPosition: true, unpackRotation: true };
    const once = {
      byAction: false,
      interruptTime: 0,
      unpackPosition: false,
      unpackRotation: false,
    };
    const effects = [
      ...template.effects.main.map((effect) => this.projectileEffect(effect, Infinity, held)),
      ...template.effects.launch.map((effect) => this.projectileEffect(effect, 0, once)),
    ].flatMap((effect) => (effect ? [effect] : []));
    this.projectileEffects.set(skill, effects);
    const { launch, loop, hit, reach, finish } = template.sounds;
    const onHit: SkillSpawnAction[] = hit
      ? [{ kind: 'hit', start: 0, sounds: [hit], shapes: undefined, around: 'target' }]
      : [];
    const onReach: SkillSpawnAction[] = [];
    if (hitSkill) this.landings.push({ skill: hitSkill, into: onHit });
    if (reachSkill) this.landings.push({ skill: reachSkill, into: onReach });
    return {
      id,
      motion,
      speed: num(mode.speed),
      speedCurve,
      speedScaleWithDistance,
      finishOnReach: template.finishOnReach,
      keepMoveOnReach: template.keepMoveOnReach,
      finishDuration: num(template.finishDuration),
      finishDistance: num(template.finishDistance),
      skill,
      radius: num(template.radius),
      sounds: {
        launch: launch ?? undefined,
        loop: loop ?? undefined,
        reach: reach ?? undefined,
        finish: finish ?? undefined,
      },
      onHit,
      onReach,
    };
  }

  private projectileEffect(
    effect: HGRPEffect,
    end: number,
    release: SkillEffectAction['release'],
  ): SkillEffectAction | undefined {
    if (!effect.name) return undefined;
    const read = this.effects.readEffect(effect, 0, end);
    return read && { ...read, release };
  }

  private mountsOf(anchor: 'owner' | 'source', host: Host): HGRPMounts {
    return anchor === 'owner' && host === 'spawned' ? ROOT_MOUNTS : this.characterMounts;
  }
}

// Of a skill's actions, those that make it heard and what they are decided by: what else the skills
// cast by projectiles as they land would do is not played
const HEARD: readonly SkillSpawnAction['kind'][] = ['sound', 'hit', 'find', 'keep', 'value'];
const heardOf = (actions: readonly SkillSpawnAction[]): SkillSpawnAction[] =>
  actions.flatMap((action): SkillSpawnAction[] => {
    if (action.kind === 'branch') {
      return [{ ...action, then: heardOf(action.then), else: heardOf(action.else) }];
    }
    return HEARD.includes(action.kind) ? [action] : [];
  });

// A target -> what it stands on: the host's own skill's target point, its owner, the character
// (the source of the chain, the main character the player controls), or the targets kept under
// a context key
function anchorOf(target: HGRPTarget): SkillSpawnAnchor | undefined {
  switch (target.kind) {
    case 'target':
      return 'target';
    case 'context':
      return { context: target.key };
    case 'owner':
      return 'owner';
    case 'source':
    case 'mainCharacter':
      return 'source';
    default:
      return undefined;
  }
}

// CameraForward is the player's aim. The viewer's player aims with the facing of the character
// they control, the source at the root of the chain, never with the view, which is free.
const PLAYER_AIM: SkillSpawnDirection = { kind: 'forward', of: 'source' };

// A selector's DirectionType between its owner and its target -> direction
function selectorDirection(
  type: string,
  owner: SkillSpawnAnchor,
  target: SkillSpawnAnchor,
): SkillSpawnDirection | undefined {
  switch (type) {
    case 'sourceForward':
      return { kind: 'forward', of: owner };
    case 'targetForward':
      return { kind: 'forward', of: target };
    case 'sourceToTarget':
      return { kind: 'between', from: owner, to: target };
    case 'targetToSource':
      return { kind: 'between', from: target, to: owner };
    case 'cameraForward':
      return PLAYER_AIM;
    default:
      return undefined;
  }
}

const COMPARES: readonly string[] = ['lt', 'le', 'gt', 'ge', 'eq'];
const compareOf = (compare: string) =>
  COMPARES.includes(compare) ? (compare as SkillCondition['compare']) : undefined;

function compareValues(a: number, compare: SkillCondition['compare'], b: number): boolean {
  switch (compare) {
    case 'lt':
      return a < b;
    case 'le':
      return a <= b;
    case 'gt':
      return a > b;
    case 'ge':
      return a >= b;
    case 'eq':
      return a === b;
  }
}

// A launch offset's DirectionType -> direction
function directionOf(type: string): SkillSpawnDirection | undefined {
  switch (type) {
    case 'sourceForward':
      return { kind: 'forward', of: 'source' };
    case 'ownerForward':
      return { kind: 'forward', of: 'owner' };
    case 'sourceToTarget':
      return { kind: 'between', from: 'source', to: 'target' };
    case 'targetToSource':
      return { kind: 'between', from: 'target', to: 'source' };
    case 'ownerToTarget':
      return { kind: 'between', from: 'owner', to: 'target' };
    case 'ownerToSource':
      return { kind: 'between', from: 'owner', to: 'source' };
    case 'cameraForward':
      return PLAYER_AIM;
    default:
      return undefined;
  }
}

function bezierMid(point: HGRPBezierPoint, num: (value: HGRPValue) => number): BezierMidPoint {
  return {
    ratio: [num(point.ratio[0]), num(point.ratio[1])],
    angle: [num(point.angle[0]), num(point.angle[1])],
    radius: [num(point.radius[0]), num(point.radius[1])],
    scaledRadius: point.scaledRadius,
  };
}

// The context keys an action needs a target in to run at all
function standsOn(action: SkillSpawnAction): string[] {
  const keyOf = (anchor: SkillSpawnAnchor) => (typeof anchor === 'object' ? [anchor.context] : []);
  switch (action.kind) {
    case 'entity':
      return keyOf(action.at.anchor);
    case 'projectile':
      return [...keyOf(action.from.anchor), ...keyOf(action.to.anchor)];
    case 'shake':
      return action.at === 'view' ? [] : keyOf(action.at.anchor);
    case 'find':
      return keyOf(action.center);
    case 'keep':
      return keyOf(action.from);
    case 'wear':
      return keyOf(action.on);
    case 'sound':
      return keyOf(action.at);
    case 'hit':
      return keyOf(action.around);
    default:
      return [];
  }
}
