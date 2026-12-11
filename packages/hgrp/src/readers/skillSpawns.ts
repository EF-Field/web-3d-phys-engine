import { quat, type ReadonlyVec3 } from 'gl-matrix';
import { mirrorRotation, unityVector } from '../frames';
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
} from '@ecs/components/rendering/SkillEffectsComponent';
import type {
  HGRPBattle,
  HGRPSkillAction,
  HGRPTimelineAction,
  HGRPVector3,
} from '../formats/battle';
import { type UnityAnimationCurve, unityCurve } from '../formats/curve';
import type { HGRPEntityLibraryFile } from '../formats/entities';
import { animatorParamWrite } from './animator';
import {
  type EffectActionCfg,
  EffectActionReader,
  type HGRPMounts,
  HGRPEnums,
  readSkillEffects,
  ROOT_MOUNTS,
  SELF_SOURCES,
  Skips,
} from './effectActions';

// What a controlled character's skills bring into the world besides their effects
// (`<actor>/battle.json`): the ability entities their SpawnAbilityEntity actions bear and the
// projectiles their LaunchProjectile actions launch, read into SkillSpawnSystem's terms
// (SkillSpawnsComponent), with what those cast in turn — their skills' effects and spawns, a
// projectile's main and launch effects — in the library the whole chain shares.
//
// A spawned entity shows the model the entity library (`_entities/`) gives it, which its skills'
// Animator writes drive; their effects still stand on its root, and an action that mounts
// anything else on it is left out. Whatever the viewer
// cannot stand for (a target it has no entity for, a value from a blackboard, a move it does not
// simulate, ...) is left out and counted by reason, never guessed.

// Enums the export carries as bare indices, in their declared order
// SpawnAbilityEntity.BornRotation
const BORN_ROTATION = [
  'Default',
  'SelfToActionOwner',
  'SelfToActionSource',
  'SourceForward',
  'CameraForward',
  'SelfToContextTarget',
  'SourceForwardXYZ',
] as const;
// AbilityEntityRootComponentData.lifeType: AbilityEntityLifeType { Limited, Infinity }
const LIFE_INFINITY = 1;
// AbilityEntityTemplateData.moveType: AbilityEntityMoveType
// The entity a following entity keeps to (followMountPointConfig.baseType), from 1
const FOLLOW_BASE = [undefined, 'Source', 'MainCharacter', 'AbilityEntityTarget'] as const;
const ENTITY_MOVE_TYPE = [
  'ControlledBySkill',
  'Surrounding',
  'FollowMountPoint',
  'StraightLineMoveTo',
  'GameplayAbilityEntity',
  'EaseFollow',
] as const;
// ProjectileComponentData.MoveModeData.moveType / parabolaDef
const PROJECTILE_MOVE_TYPE = [
  'StraightLine',
  'Parabola',
  'Bezier2D',
  'Bezier3D',
  'Surround',
] as const;
const PARABOLA_DEF = ['BySpeedAndGravity', 'ByVertexAndDynamicDuration'] as const;

// SkillData.DEFAULT_DUMMY_POSITION_OFFSET, taken when a skill's own offset is (near) zero
const DEFAULT_DUMMY_OFFSET: HGRPVector3 = { x: 0, y: 0, z: 4 };
const DUMMY_EPSILON = 1e-5;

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

interface BlackboardValue {
  useBlackboardKey: boolean | number;
  value: number;
  blackboardKey?: string;
}

// A skill's blackboard entry (SkillData.blackboard): its value as the skill data sets it; a
// dynamic one is set at run time (by level, potential, ...)
interface BlackboardEntry {
  key: string;
  valueDouble: number;
  isDynamic: boolean;
}

interface SelectorData {
  finderData?: {
    $type: string;
    positionOffset: HGRPVector3;
    rotationOffset: HGRPVector3 & { w: number };
    snapToNavmesh?: boolean | number;
  };
  validatorData?: { $type: string; query?: TagQuery }[];
  postProcessorData?: { $type: string }[];
}

// DirectionSettings: a DirectionType from a source to a target — the action's own, or those
// named when `customSourceAndTarget`
interface DirectionSettings {
  directionType: number;
  source?: TargetSettings;
  target?: TargetSettings;
  sourceMountPoint: number;
  targetMountPoint: number;
  customSourceAndTarget: boolean;
  clampToXZ: boolean;
  invertDirection: boolean;
}

interface TargetSettings {
  targetSource: number;
  targetGroupKey: string;
  centerType: number;
  centerContextKey: string;
  centerToGround: boolean;
  selectorOwner: number;
  ownerContextKey: string;
  selectorData?: SelectorData;
  enableAdvancedDirection: boolean;
  advancedDirection: DirectionSettings;
  selectorDirection: number;
  target: number;
  targetContextKey: string;
}

// FindTargetActionData: a selector and what it is read against, as TargetSettings names them
// for an InstantSearch
interface FindTargetData {
  targetGroupKey: string;
  center: number;
  centerContextKey: string;
  useCenterEntityMountPoint: boolean;
  centerToGround: boolean;
  selectorOwner: number;
  selectorOwnerContextKey: string;
  selectorData?: SelectorData;
  selectorDirection: number;
  target: number;
  contextKey: string;
  useAdvancedDirectionSetting: boolean;
  advancedSelectorDirection: DirectionSettings;
}

interface ConvertTargetData {
  convertFrom: TargetSettings;
  targetGroupKey: string;
  operationType: number;
  excludeTarget: number;
}

// The selector of a find, whichever action holds it
interface Selector {
  key: string;
  center: number;
  centerKey: string;
  centerToGround: boolean;
  owner: number;
  ownerKey: string;
  data: SelectorData | undefined;
  direction: number;
  target: number;
  targetKey: string;
  advancedDirection: DirectionSettings | undefined;
  centerMount: boolean;
}

interface CheckEntityNumData {
  checkTarget: TargetSettings;
  minNum: number;
  containsHittableTarget: boolean | number;
  compareType: number;
}

// ConvertToTargetContext.Data.OperationType.None: the targets are kept as they are
const CONVERT_NONE = 0;

// OwnerSpawnedEntityFinder's spawnedObjectType for ability entities
const SPAWNED_ABILITY_ENTITY = 512;

// A TagValidator's query. Its type enum is not exported; type 0 over one tag can only ask that
// the entity carry it, whether it means any or all
interface TagQuery {
  queryType: number;
  tags: { tagId: number }[];
}
const TAG_QUERY_ANY_OR_ALL = 0;

interface SpawnData {
  bornAt: TargetSettings;
  bornMountPoint: number;
  bornPosOffset: HGRPVector3;
  useBornPosOffsetDirection: boolean;
  attachToClosestMeshPoint: boolean;
  yRotateFromBoneToCurPos: boolean;
  bornRotation: number;
  useAdvancedDirectionSetting: boolean;
  advancedDirectionSetting: DirectionSettings;
  clampToXZPlane: boolean;
  applyBornRotationOffset: boolean;
  bornRotationOffset: HGRPVector3 & { w: number };
  overrideDuration: boolean;
  duration: BlackboardValue;
}

interface LaunchData {
  emitPos: TargetSettings;
  overrideEmitBone: boolean;
  emitMountPoint: number;
  useWeaponMp: boolean;
  emitPosOffsetForward: number;
  emitPosFixedOffset: HGRPVector3;
  emitPosRandomOffset: HGRPVector3;
  targetSettings: TargetSettings;
  overrideHitBone: boolean;
  hitMountPoint: number;
  useWeaponHitMp: boolean;
  hitBoneOffsetForward: number;
  hitBoneFixedOffset: HGRPVector3;
  hitBoneRandomOffset: HGRPVector3;
  castSkillOnLaunch: boolean;
  castSkillOnHit: boolean;
  castSkillOnBlock: boolean;
  castSkillOnReach: boolean;
  castSkillOnFinish: boolean;
}

interface BezierPointData {
  usePresetPoint: boolean | number;
  xRatioRange: { x: BlackboardValue; y: BlackboardValue };
  yzAngleRange: { x: BlackboardValue; y: BlackboardValue };
  yzRadiusRange: { x: BlackboardValue; y: BlackboardValue };
  scaledYzRadius: boolean | number;
}

interface MoveModeData {
  moveType: number;
  parabolaDef: number;
  speed: BlackboardValue;
  speedCurve: UnityAnimationCurve;
  useSpeedScaleWithDistance: boolean | number;
  speedScaleWithDistance: UnityAnimationCurve;
  travelDuration: BlackboardValue;
  vertexYOffset: BlackboardValue;
  gravity: BlackboardValue;
  bezierMidPoint1: BezierPointData;
  bezierMidPoint2: BezierPointData;
}

interface ProjectileData {
  finishDuration: BlackboardValue;
  finishDistance: BlackboardValue;
  finishOnReach: boolean | number;
  keepMoveOnReach: boolean | number;
  useSegmentMove: boolean | number;
  moveSegments: { moveModeId: string }[];
  moveModeDict: { _keyData: string[]; _valueData: MoveModeData[] };
  mainEffectFinishType: number;
  mainEffects: EffectActionCfg[];
  launchEffects: EffectActionCfg[];
  reachEffects: EffectActionCfg[];
  hitEffects: EffectActionCfg[];
  blockEffects: EffectActionCfg[];
  finishEffects: EffectActionCfg[];
}

type Host = 'character' | 'spawned';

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
    if (skill.dummy?.canDummyCast) aims.set(id, dummyAim(skill.dummy.positionOffset));
  }
  const library = reader.resolveSpawned(loaded);
  return {
    spawns: { bySkill, aims, library, entityModels: reader.entityModels },
    skips: reader.skips,
  };
}

// A no-target cast's aim offset, mirrored into the engine's frame
function dummyAim(offset: HGRPVector3): ReadonlyVec3 {
  const near = Math.hypot(offset.x, offset.y, offset.z) <= DUMMY_EPSILON;
  const { x, y, z } = near ? DEFAULT_DUMMY_OFFSET : offset;
  return [-x, y, z];
}

class SpawnReader {
  readonly skips = new Skips();
  readonly entityModels = new Map<string, string>();
  // The model of the entity casting each queued skill, and the skill being read
  private readonly skillModels = new Map<string, string>();
  private reading: string | undefined;
  private readonly enums: HGRPEnums;
  private readonly effects: EffectActionReader;
  // Skills spawned hosts cast, waiting to be read, and those read
  private readonly pending: string[] = [];
  private readonly queued = new Set<string>();
  private readonly projectiles = new Map<string, ProjectileTemplate | string>();
  private readonly projectileEffects = new Map<string, SkillEffectAction[]>();

  constructor(
    private readonly battle: HGRPBattle,
    private readonly characterMounts: HGRPMounts,
    private readonly entities: HGRPEntityLibraryFile | undefined,
  ) {
    this.enums = new HGRPEnums(battle);
    this.effects = new EffectActionReader(battle, ROOT_MOUNTS, SELF_SOURCES.spawned, this.skips);
  }

  readSkill(id: string, host: Host): SkillSpawnAction[] {
    const skill = this.battle.skills[id];
    if (!skill) return [];
    this.reading = id;
    this.blackboard = Array.isArray(skill.blackboard)
      ? (skill.blackboard as BlackboardEntry[])
      : [];
    return skill.actions.flatMap((action) => {
      const read = this.read(action, skill.frameRate, host);
      return read ? [read] : [];
    });
  }

  // The library: what every queued skill does on a spawned host, read until no more are queued
  resolveSpawned(loaded: Map<string, LoadedSkillEffect>): SkillSpawnLibrary {
    const spawns = new Map<string, SkillSpawnAction[]>();
    const effects = new Map<string, SkillEffectAction[]>();
    const durations = new Map<string, number>();
    while (this.pending.length > 0) {
      const id = this.pending.pop()!;
      const skill = this.battle.skills[id];
      if (!skill) {
        this.skips.add('a spawned skill not in battle.json');
        continue;
      }
      durations.set(id, skill.durationFrame / skill.frameRate);
      spawns.set(id, this.readSkill(id, 'spawned'));
      effects.set(id, readSkillEffects(this.battle, skill, this.effects, 'spawned'));
    }
    // The projectiles, those launched by the character's skills and by the queued ones
    for (const [skill, actions] of this.projectileEffects) effects.set(skill, actions);
    return { spawns, effects, loaded, durations, models: new Map() };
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
        return this.spawn(action, start, host);
      case 'projectile':
        return this.launch(action, start, host);
      case 'finishOwner': {
        const owner = (action.data as { owner: TargetSettings }).owner;
        const name = this.enums.nameOf('TargetSource', owner.targetSource);
        if (name !== 'Owner' && name !== 'Context') return this.skips.add(`finishes ${name}`);
        return { kind: 'finish', start, of: targetSourceAnchor(name, owner.targetGroupKey)! };
      }
      case 'findTarget': {
        const data = action.data as unknown as FindTargetData;
        return this.find(
          {
            key: data.targetGroupKey,
            center: data.center,
            centerKey: data.centerContextKey,
            centerToGround: data.centerToGround,
            owner: data.selectorOwner,
            ownerKey: data.selectorOwnerContextKey,
            data: data.selectorData,
            direction: data.selectorDirection,
            target: data.target,
            targetKey: data.contextKey,
            advancedDirection: data.useAdvancedDirectionSetting
              ? data.advancedSelectorDirection
              : undefined,
            centerMount: data.useCenterEntityMountPoint,
          },
          start,
        );
      }
      case 'convertTarget':
        return this.convert(action.data as unknown as ConvertTargetData, start);
      case 'branch':
        return this.branch(action, frameRate, host, start);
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

  // The blackboard of the skill whose actions are being read
  private blackboard: BlackboardEntry[] = [];

  // A value of an action, or of the skill's blackboard when it names a key whose value the
  // skill data sets; undefined when it is set at run time
  private valueOf(value: BlackboardValue): number | undefined {
    if (!value.useBlackboardKey) return value.value;
    const entry = this.blackboard.find((e) => e.key === value.blackboardKey);
    return entry && !entry.isDynamic ? entry.valueDouble : undefined;
  }

  // IfElseAction: its conditions on the runtime's state, its sides read; a condition decided by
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
    const side = (actions: HGRPTimelineAction[]) =>
      actions.flatMap((inner) => {
        const read = this.read(inner, frameRate, host);
        return read ? [read] : [];
      });
    const then = decided === false ? [] : side(action.then);
    const otherwise = decided === false || when.length > 0 ? side(action.else) : [];
    if (decided === false) {
      return otherwise.length > 0
        ? { kind: 'branch', start, when: [], then: otherwise, else: [] }
        : undefined;
    }
    if (then.length === 0 && otherwise.length === 0) return undefined;
    return { kind: 'branch', start, when, then, else: otherwise };
  }

  // A branch condition: one the runtime decides, one decided here, or why it cannot be had
  private condition(
    condition: { type: string } & Record<string, unknown>,
    host: Host,
  ): SkillCondition | boolean | string {
    switch (condition.type) {
      case 'CheckEntityNum+Data': {
        const data = condition as unknown as CheckEntityNumData;
        if (data.containsHittableTarget) return 'hittable targets';
        const compare = COMPARE[this.enums.nameOf('CompareType', data.compareType)];
        if (!compare) return `compare ${data.compareType}`;
        const of = this.counted(data.checkTarget);
        if (typeof of === 'string') return of;
        return { of, compare, than: data.minNum };
      }
      case 'CompareFloat+Data': {
        // Decided here when both sides are values the skill data sets
        const data = condition as unknown as {
          valueA: BlackboardValue;
          valueB: BlackboardValue;
          compare: number;
        };
        const a = this.valueOf(data.valueA);
        const b = this.valueOf(data.valueB);
        const compare = COMPARE[this.enums.nameOf('CompareType', data.compare)];
        if (!compare) return `compare ${data.compare}`;
        // A value of the character's blackboard, which a spawned entity is handed on its birth
        // (assignEntityBlackboard): the runtime reads it on the character
        const key = data.valueA.useBlackboardKey ? data.valueA.blackboardKey : undefined;
        if (key && this.battle.entityBlackboard.some((e) => e.key === key) && b !== undefined) {
          return { blackboard: key, compare, than: b };
        }
        if (a === undefined || b === undefined) return 'a value set at run time';
        return compareValues(a, compare, b);
      }
      case 'CheckMainCharacterCondition+Data': {
        // As the cook decides it (MAIN_CHARACTER_SOURCES in hgrp-cook battle)
        const source = (condition.checkTarget as TargetSettings).targetSource;
        const name = this.enums.nameOf('TargetSource', source);
        if (name === 'Source' || name === 'MainCharacter') return true;
        if (name === 'Owner') return host === 'character';
        return `main character ${name}`;
      }
      default:
        return condition.type.split('+')[0];
    }
  }

  // What a CheckEntityNum counts
  private counted(target: TargetSettings): Extract<SkillCondition, { of: unknown }>['of'] | string {
    const source = this.enums.nameOf('TargetSource', target.targetSource);
    if (source === 'InstantSearch') {
      const owner = actionTargetAnchor(
        this.enums.nameOf('ActionTargetType', target.selectorOwner),
        target.ownerContextKey,
      );
      const finder = this.finder(target.selectorData, owner);
      return typeof finder === 'string' ? finder : { kind: 'find', finder };
    }
    const anchor = targetSourceAnchor(source, target.targetGroupKey);
    return anchor ? { kind: 'anchor', anchor } : `count of ${source}`;
  }

  // An advanced direction setting: the direction type from the source to the target — the caller's,
  // or those the settings name; or why it cannot be had
  private advancedDirection(
    settings: DirectionSettings,
    source: SkillSpawnAnchor,
    target: SkillSpawnAnchor,
  ): SkillSpawnDirection | string {
    if (settings.sourceMountPoint || settings.targetMountPoint) return 'a direction between mounts';
    let from = source;
    let to = target;
    if (settings.customSourceAndTarget) {
      const anchorOf = (named: TargetSettings | undefined) =>
        named &&
        targetSourceAnchor(
          this.enums.nameOf('TargetSource', named.targetSource),
          named.targetGroupKey,
        );
      const a = anchorOf(settings.source);
      const b = anchorOf(settings.target);
      if (!a || !b) return 'a direction between searched targets';
      from = a;
      to = b;
    }
    const name = this.enums.nameOf('DirectionType', settings.directionType);
    if (settings.invertDirection) [from, to] = [to, from];
    const direction = selectorDirection(name, from, to);
    if (!direction) return `a direction ${name}`;
    if (settings.invertDirection && direction.kind !== 'between') return `an inverted ${name}`;
    return direction;
  }

  // FindTargetAction (and an InstantSearch kept by ConvertToTargetContext)
  private find(selector: Selector, start: number): SkillSpawnAction | undefined {
    if (selector.centerMount) return this.skips.add('find around a mount of its center');
    const anchorOf = (value: number, key: string) =>
      actionTargetAnchor(this.enums.nameOf('ActionTargetType', value), key);
    const center = anchorOf(selector.center, selector.centerKey);
    const owner = anchorOf(selector.owner, selector.ownerKey);
    const finder = this.finder(selector.data, owner);
    if (typeof finder === 'string') return this.skips.add(finder);
    const target = anchorOf(selector.target, selector.targetKey);
    if (!center || !owner || !target) return this.skips.add('find on a current target');
    let direction: SkillSpawnDirection | string;
    if (selector.advancedDirection) {
      direction = this.advancedDirection(selector.advancedDirection, owner, target);
    } else {
      const directionName = this.enums.nameOf('DirectionType', selector.direction);
      direction = selectorDirection(directionName, owner, target) ?? `find along ${directionName}`;
    }
    if (typeof direction === 'string') return this.skips.add(direction);
    return {
      kind: 'find',
      start,
      key: selector.key,
      center,
      grounded: selector.centerToGround,
      direction,
      finder,
    };
  }

  // ConvertToTargetContext with no operation: the targets kept as they are
  private convert(data: ConvertTargetData, start: number): SkillSpawnAction | undefined {
    if (data.operationType !== CONVERT_NONE) return this.skips.add('converted targets');
    const from = data.convertFrom;
    const source = this.enums.nameOf('TargetSource', from.targetSource);
    if (source === 'InstantSearch') {
      return this.find(
        {
          key: data.targetGroupKey,
          center: from.centerType,
          centerKey: from.centerContextKey,
          centerToGround: from.centerToGround,
          owner: from.selectorOwner,
          ownerKey: from.ownerContextKey,
          data: from.selectorData,
          direction: from.selectorDirection,
          target: from.target,
          targetKey: from.targetContextKey,
          advancedDirection: from.enableAdvancedDirection ? from.advancedDirection : undefined,
          centerMount: false,
        },
        start,
      );
    }
    const anchor = targetSourceAnchor(source, from.targetGroupKey);
    if (!anchor) return this.skips.add(`keeps ${source}`);
    return { kind: 'keep', start, key: data.targetGroupKey, from: anchor };
  }

  // A selector's finder in SkillSpawnSystem's terms; validators and post-processors are kept
  // only where they say what the finder is. `owner` is the selector's owner.
  private finder(
    selector: SelectorData | undefined,
    owner: SkillSpawnAnchor | undefined,
  ): SkillTargetFinder | string {
    const type = selector?.finderData?.$type ?? '';
    const name = type.split(',')[0].split('+').slice(-2)[0];
    const validators = (selector?.validatorData ?? []).map(
      (v) => v.$type.split(',')[0].split('+').slice(-2)[0],
    );
    const filtered = validators.length > 0 || (selector?.postProcessorData ?? []).length > 0;
    switch (name) {
      case 'FixedPointFinder': {
        const finder = selector!.finderData!;
        if (finder.snapToNavmesh) return 'a fixed point snapped to the navmesh';
        if (filtered) return 'a fixed point filtered';
        const { x, y, z, w } = finder.rotationOffset;
        return {
          kind: 'point',
          offset: unityVector(finder.positionOffset),
          rotation: mirrorRotation(quat.fromValues(x, y, z, w)),
        };
      }
      case 'CharacterTeamFinder':
        if (
          validators.length === 1 &&
          validators[0] === 'MainCharacterValidator' &&
          !selector?.postProcessorData?.length
        ) {
          return { kind: 'mainCharacter' };
        }
        return 'the squad, filtered';
      case 'MainTargetFinder':
      case 'AllEnemyFinder':
        return filtered ? 'enemies, filtered' : { kind: 'hostile' };
      case 'HitBoxFinder': {
        const faction = (selector!.finderData as unknown as { factionTarget: number })
          .factionTarget;
        if (this.enums.nameOf('FactionTarget', faction) !== 'Anti') return 'allies in a hit box';
        return { kind: 'hostile' };
      }
      case 'OwnerSpawnedEntityFinder': {
        const type = (selector!.finderData as unknown as { spawnedObjectType: number })
          .spawnedObjectType;
        if (type !== SPAWNED_ABILITY_ENTITY) return `spawned objects of type ${type}`;
        if (selector?.postProcessorData?.length) return 'spawned entities, post-processed';
        if (!owner) return 'entities spawned by a current target';
        const tags: number[] = [];
        for (const [index, validator] of (selector?.validatorData ?? []).entries()) {
          const query = validator.query;
          if (validators[index] !== 'TagValidator' || !query) {
            return `spawned entities filtered by ${validators[index]}`;
          }
          if (query.queryType !== TAG_QUERY_ANY_OR_ALL || query.tags.length !== 1) {
            return 'spawned entities by a tag query';
          }
          tags.push(query.tags[0].tagId);
        }
        return { kind: 'spawned', by: owner, tags };
      }
      default:
        return `a ${name || 'missing'} finder`;
    }
  }

  // SpawnAbilityEntity
  private spawn(
    action: Extract<HGRPSkillAction, { kind: 'spawn' }>,
    start: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const template = this.battle.abilityEntities[action.entity];
    if (!template) return this.skips.add('ability entity template not in the export');
    const data = action.data as unknown as SpawnData;
    const root = (template.root ?? template.data) as {
      lifeType: number;
      duration: number;
      durationBB: BlackboardValue;
    };
    // The lifetime is durationBB, unless it is a plain zero, which leaves `duration`
    if (root.lifeType !== LIFE_INFINITY && root.durationBB.useBlackboardKey) {
      return this.skips.add('entity lifetime from a blackboard');
    }
    let lifetime =
      root.lifeType === LIFE_INFINITY
        ? Infinity
        : root.durationBB.value !== 0
          ? root.durationBB.value
          : root.duration;
    if (data.overrideDuration) {
      const duration = this.valueOf(data.duration);
      if (duration === undefined)
        return this.skips.add('entity lifetime from a dynamic blackboard value');
      lifetime = duration;
    }
    if (data.useBornPosOffsetDirection) return this.skips.add('born offset along a direction');
    if (data.attachToClosestMeshPoint) return this.skips.add('born on the closest mesh point');
    if (data.yRotateFromBoneToCurPos) return this.skips.add('born turned from a bone');
    const at = this.bornAt(data, host);
    if (typeof at === 'string') return this.skips.add(at);
    const rotation = data.useAdvancedDirectionSetting
      ? 'Advanced'
      : BORN_ROTATION[data.bornRotation];
    let facing: SkillSpawnDirection;
    switch (rotation) {
      case 'Advanced': {
        // From the action's source to its target
        const direction = this.advancedDirection(data.advancedDirectionSetting, 'source', 'target');
        if (typeof direction === 'string') return this.skips.add(`born facing ${direction}`);
        facing = direction;
        break;
      }
      case 'Default':
        facing = { kind: 'world' };
        break;
      case 'SelfToActionOwner':
        facing = { kind: 'toward', anchor: 'owner' };
        break;
      case 'SelfToActionSource':
        facing = { kind: 'toward', anchor: 'source' };
        break;
      case 'SourceForward':
      case 'SourceForwardXYZ':
        facing = { kind: 'forward', of: 'source' };
        break;
      case 'CameraForward':
        facing = { kind: 'camera' };
        break;
      default:
        return this.skips.add(`born rotation ${rotation ?? data.bornRotation}`);
    }
    const { x, y, z, w } = data.bornRotationOffset;

    // TODO(hgrp): laevat E's fireball (abilityentity_chr_0016_laevat_normal_skill,
    // ControlledBySkill with canMove) does not match the reference renders yet, cause not
    // diagnosed: how a ControlledBySkill entity that canMove moves is not known from the data.
    const { moveType: moveIndex, followMountPointConfig: followConfig } = template.data as {
      moveType: number;
      followMountPointConfig: { baseType: number; mountPoint: number; followSelfRotation: number };
    };
    const moveType = ENTITY_MOVE_TYPE[moveIndex];
    let follows: SkillSpawnFollow | undefined;
    if (moveType === 'FollowMountPoint') {
      const follow = this.follows(followConfig);
      if (typeof follow === 'string') this.skips.add(`entity follows ${follow} (spawned standing)`);
      else follows = follow;
    } else if (moveType !== 'ControlledBySkill') {
      this.skips.add(`entity moves ${moveType} (spawned standing)`);
    }
    const skill = action.skill || undefined;
    if ((template.data as { hasModel: number | boolean }).hasModel) {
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
      skill,
      at,
      facing,
      clampToXZ:
        data.clampToXZPlane ||
        (data.useAdvancedDirectionSetting && data.advancedDirectionSetting.clampToXZ),
      rotationOffset: data.applyBornRotationOffset
        ? mirrorRotation(quat.fromValues(x, y, z, w))
        : quat.create(),
    };
  }

  // The source's mount a FollowMountPoint entity keeps to, or why it keeps to none the viewer has
  private follows(config: {
    baseType: number;
    mountPoint: number;
    followSelfRotation: number;
  }): SkillSpawnFollow | string {
    const base = FOLLOW_BASE[config.baseType];
    // The viewer's main character is the source at the root of the chain
    if (base !== 'Source' && base !== 'MainCharacter') return base ?? `base ${config.baseType}`;
    const mount = this.characterMounts.mount(this.enums.nameOf('MountPoint', config.mountPoint));
    if (typeof mount === 'string') return mount;
    return { mount, rotation: Boolean(config.followSelfRotation) };
  }

  // Where SpawnAbilityEntity.bornAt puts it: a target entity's mount plus the offset turned by
  // the mount, a target point plus the offset, or a fixed point found around a center
  private bornAt(data: SpawnData, host: Host): SkillSpawnPoint | string {
    const { bornAt } = data;
    const offset = unityVector(data.bornPosOffset);
    const source = this.enums.nameOf('TargetSource', bornAt.targetSource);
    if (source === 'InstantSearch') {
      const finder = bornAt.selectorData?.finderData;
      if (!finder || !finder.$type.includes('FixedPointFinder')) return 'born at a searched point';
      const p = finder.positionOffset;
      const r = finder.rotationOffset;
      if (p.x || p.y || p.z || r.x || r.y || r.z) return 'born at a fixed point off its center';
      const center = this.enums.nameOf('ActionTargetType', bornAt.centerType);
      const anchor = actionTargetAnchor(center, bornAt.centerContextKey);
      if (!anchor) return `born around ${center}`;
      return {
        anchor,
        mount: undefined,
        offset,
        offsetIn: { kind: 'world' },
        grounded: bornAt.centerToGround,
      };
    }
    const anchor = targetSourceAnchor(source, bornAt.targetGroupKey);
    if (!anchor) return `born at ${source}`;
    if (typeof anchor === 'object') {
      const mountName = this.enums.nameOf('MountPoint', data.bornMountPoint);
      if (mountName !== 'None' && mountName !== 'ModelRoot')
        return `born on a context target's ${mountName}`;
    }
    if (anchor === 'target' || typeof anchor === 'object') {
      return { anchor, mount: undefined, offset, offsetIn: { kind: 'world' }, grounded: false };
    }
    const mount = this.mountsOf(anchor, host).mount(
      this.enums.nameOf('MountPoint', data.bornMountPoint),
    );
    if (typeof mount === 'string') return `born on ${mount}`;
    return { anchor, mount, offset, offsetIn: { kind: 'mount' }, grounded: false };
  }

  // LaunchProjectile
  private launch(
    action: Extract<HGRPSkillAction, { kind: 'projectile' }>,
    start: number,
    host: Host,
  ): SkillSpawnAction | undefined {
    const projectile = this.projectile(action.projectile);
    if (typeof projectile === 'string') return this.skips.add(projectile);
    const template = this.battle.projectiles[action.projectile];
    const data = action.data as unknown as LaunchData;
    if (data.castSkillOnLaunch || data.castSkillOnHit || data.castSkillOnBlock) {
      this.skips.add('projectile skills on launch / hit / block not cast');
    }
    if (data.castSkillOnReach || data.castSkillOnFinish) {
      this.skips.add('projectile skills on reach / finish not cast');
    }
    if (isNonZero(data.emitPosRandomOffset) || isNonZero(data.hitBoneRandomOffset)) {
      this.skips.add('random emit / hit offset left out');
    }

    // A projectile's launch point: from the emit target's mount, the fixed offset in the look along
    // its direction type
    if (data.useWeaponMp) return this.skips.add('emits from a world weapon');
    let emitMount = data.emitMountPoint;
    if (!data.overrideEmitBone) {
      if (template.useWeaponEmitMountPoint) return this.skips.add('emits from a world weapon');
      emitMount = template.emitMountPoint;
    }
    const from = this.launchPoint(
      data.emitPos,
      emitMount,
      data.emitPosFixedOffset,
      data.emitPosOffsetForward,
      host,
    );
    if (typeof from === 'string') return this.skips.add(`emits ${from}`);
    if (data.useWeaponHitMp) return this.skips.add('aims at a world weapon');
    const hitMount = data.overrideHitBone ? data.hitMountPoint : template.hitMountPoint;
    const to = this.launchPoint(
      data.targetSettings,
      hitMount,
      data.hitBoneFixedOffset,
      data.hitBoneOffsetForward,
      host,
    );
    if (typeof to === 'string') return this.skips.add(`aims ${to}`);
    return { kind: 'projectile', start, projectile, from, to };
  }

  private launchPoint(
    target: TargetSettings,
    mountPoint: number,
    offset: HGRPVector3,
    direction: number,
    host: Host,
  ): SkillSpawnPoint | string {
    const source = this.enums.nameOf('TargetSource', target.targetSource);
    const anchor = targetSourceAnchor(source, target.targetGroupKey);
    if (!anchor) return `at ${source}`;
    if (typeof anchor === 'object' && isNonZero(offset)) return 'offset from a context target';
    // The offset goes with a target entity's mount; a target point stands alone
    if (anchor === 'target' || typeof anchor === 'object') {
      return {
        anchor,
        mount: undefined,
        offset: [0, 0, 0],
        offsetIn: { kind: 'world' },
        grounded: false,
      };
    }
    const mount = this.mountsOf(anchor, host).mount(this.enums.nameOf('MountPoint', mountPoint));
    if (typeof mount === 'string') return `from ${mount}`;
    if (!isNonZero(offset)) {
      return { anchor, mount, offset: [0, 0, 0], offsetIn: { kind: 'world' }, grounded: false };
    }
    const along = directionOf(this.enums.nameOf('DirectionType', direction));
    if (!along) return `offset along ${this.enums.nameOf('DirectionType', direction)}`;
    return {
      anchor,
      mount,
      offset: unityVector(offset),
      offsetIn: { kind: 'look', along },
      grounded: false,
    };
  }

  // A projectile template in SkillSpawnSystem's terms, its main and launch effects read as the
  // timeline of the skill it casts; or why it is left out
  private projectile(id: string): ProjectileTemplate | string {
    const known = this.projectiles.get(id);
    if (known) return known;
    const resolved = this.readProjectile(id);
    this.projectiles.set(id, resolved);
    return resolved;
  }

  private readProjectile(id: string): ProjectileTemplate | string {
    const template = this.battle.projectiles[id];
    if (!template) return 'projectile template not in the export';
    const data = template.data as unknown as ProjectileData;
    if (data.useSegmentMove) return 'projectile moves in segments';
    const modes = data.moveModeDict;
    const modeId = data.moveSegments[0]?.moveModeId;
    const mode = modes._valueData[modes._keyData.indexOf(modeId)] ?? modes._valueData[0];
    if (!mode) return 'projectile has no move mode';
    const values = [mode.speed, data.finishDuration, data.finishDistance];
    const kind = PROJECTILE_MOVE_TYPE[mode.moveType];
    let motion: ProjectileMotion;
    switch (kind) {
      case 'StraightLine':
        motion = { kind: 'straight' };
        break;
      case 'Parabola':
        if (PARABOLA_DEF[mode.parabolaDef] === 'BySpeedAndGravity') {
          values.push(mode.gravity);
          motion = { kind: 'parabola', by: 'speedAndGravity', gravity: mode.gravity.value };
        } else {
          values.push(mode.travelDuration, mode.vertexYOffset);
          motion = {
            kind: 'parabola',
            by: 'vertexAndDuration',
            travelDuration: mode.travelDuration.value,
            vertexYOffset: mode.vertexYOffset.value,
          };
        }
        break;
      case 'Bezier2D':
      case 'Bezier3D': {
        const points =
          kind === 'Bezier2D'
            ? [mode.bezierMidPoint1]
            : [mode.bezierMidPoint1, mode.bezierMidPoint2];
        if (points.some((point) => point.usePresetPoint))
          return 'projectile curves through a preset point';
        for (const point of points) {
          values.push(
            point.xRatioRange.x,
            point.xRatioRange.y,
            point.yzAngleRange.x,
            point.yzAngleRange.y,
            point.yzRadiusRange.x,
            point.yzRadiusRange.y,
          );
        }
        motion = { kind: 'bezier', mids: points.map(bezierMid) };
        break;
      }
      default:
        return `projectile moves ${kind ?? mode.moveType}`;
    }
    if (values.some((value) => value.useBlackboardKey)) return 'projectile value from a blackboard';
    let speedCurve;
    let speedScaleWithDistance;
    try {
      speedCurve = unityCurve(mode.speedCurve, `${id} speedCurve`);
      speedScaleWithDistance = mode.useSpeedScaleWithDistance
        ? unityCurve(mode.speedScaleWithDistance, `${id} speedScaleWithDistance`)
        : undefined;
    } catch (error) {
      return (error as Error).message;
    }
    if (data.mainEffectFinishType !== 0) {
      this.skips.add('projectile main effects finish early (finished with the flight)');
    }
    for (const list of ['reachEffects', 'hitEffects', 'blockEffects', 'finishEffects'] as const) {
      if (data[list].length > 0) this.skips.add(`projectile ${list} (no target entity to meet)`);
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
      ...data.mainEffects.map((cfg) => this.projectileEffect(cfg, Infinity, held)),
      ...data.launchEffects.map((cfg) => this.projectileEffect(cfg, 0, once)),
    ].flatMap((effect) => (effect ? [effect] : []));
    this.projectileEffects.set(skill, effects);
    return {
      id,
      motion,
      speed: mode.speed.value,
      speedCurve,
      speedScaleWithDistance,
      finishOnReach: Boolean(data.finishOnReach),
      keepMoveOnReach: Boolean(data.keepMoveOnReach),
      finishDuration: data.finishDuration.value,
      finishDistance: data.finishDistance.value,
      skill,
    };
  }

  private projectileEffect(
    cfg: EffectActionCfg,
    end: number,
    release: SkillEffectAction['release'],
  ): SkillEffectAction | undefined {
    if (!cfg.effectName) return undefined;
    const read = this.effects.readCfg(cfg.effectName, cfg, 0, end);
    return read && { ...read, release };
  }

  private mountsOf(anchor: 'owner' | 'source', host: Host): HGRPMounts {
    return anchor === 'owner' && host === 'spawned' ? ROOT_MOUNTS : this.characterMounts;
  }
}

// TargetSource -> what it stands on: the host's own skill's target point, its owner, the
// character (the source of the chain, the main character the player controls), or the targets
// kept under `key`
function targetSourceAnchor(name: string, key: string): SkillSpawnAnchor | undefined {
  switch (name) {
    case 'Target':
      return 'target';
    case 'Context':
      return { context: key };
    case 'Owner':
      return 'owner';
    case 'Source':
    case 'MainCharacter':
      return 'source';
    default:
      return undefined;
  }
}

// ActionTargetType -> anchor
function actionTargetAnchor(name: string, key: string): SkillSpawnAnchor | undefined {
  switch (name) {
    case 'ContextTarget':
      return { context: key };
    case 'ActionSource':
    case 'MainCharacter':
      return 'source';
    case 'ActionOwner':
      return 'owner';
    case 'InputTarget':
      return 'target';
    default:
      return undefined;
  }
}

// A selector's DirectionType between its owner and its target -> direction
function selectorDirection(
  name: string,
  owner: SkillSpawnAnchor,
  target: SkillSpawnAnchor,
): SkillSpawnDirection | undefined {
  switch (name) {
    case 'SourceForward':
      return { kind: 'forward', of: owner };
    case 'TargetForward':
      return { kind: 'forward', of: target };
    case 'SourceToTarget':
      return { kind: 'between', from: owner, to: target };
    case 'TargetToSource':
      return { kind: 'between', from: target, to: owner };
    case 'CameraForward':
      return { kind: 'camera' };
    default:
      return undefined;
  }
}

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

const COMPARE: Record<string, SkillCondition['compare'] | undefined> = {
  LT: 'lt',
  LE: 'le',
  GT: 'gt',
  GE: 'ge',
  Equals: 'eq',
};

// DirectionType -> direction
function directionOf(name: string): SkillSpawnDirection | undefined {
  switch (name) {
    case 'SourceForward':
      return { kind: 'forward', of: 'source' };
    case 'OwnerForward':
      return { kind: 'forward', of: 'owner' };
    case 'SourceToTarget':
      return { kind: 'between', from: 'source', to: 'target' };
    case 'TargetToSource':
      return { kind: 'between', from: 'target', to: 'source' };
    case 'OwnerToTarget':
      return { kind: 'between', from: 'owner', to: 'target' };
    case 'OwnerToSource':
      return { kind: 'between', from: 'owner', to: 'source' };
    case 'CameraForward':
      return { kind: 'camera' };
    default:
      return undefined;
  }
}

function bezierMid(point: BezierPointData): BezierMidPoint {
  return {
    ratio: [point.xRatioRange.x.value, point.xRatioRange.y.value],
    angle: [point.yzAngleRange.x.value, point.yzAngleRange.y.value],
    radius: [point.yzRadiusRange.x.value, point.yzRadiusRange.y.value],
    scaledRadius: Boolean(point.scaledYzRadius),
  };
}

function isNonZero({ x, y, z }: HGRPVector3): boolean {
  return x !== 0 || y !== 0 || z !== 0;
}
