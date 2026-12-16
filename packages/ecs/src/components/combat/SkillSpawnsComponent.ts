import type { ReadonlyQuat, ReadonlyVec3, vec3 } from 'gl-matrix';
import type { CameraImpulse } from '@animation/camera/impulse';
import type { Curve } from '@animation/curve';
import type { AnimParamWrite, AnimProgram } from '@animation/graph/program';
import { Component } from '../../core/ecs/Component';
import type {
  LoadedSkillEffect,
  SkillEffectAction,
  SkillEffectMount,
} from '../rendering/SkillEffectsComponent';

/**
 * What a spawn point or direction stands on: the host whose timeline runs the action (its
 * owner), the character at the root of the host's chain of spawns (its source: the host itself
 * for a character), the cast's target point, or the first of the targets the cast found and
 * keeps under a name (a context target: an entity or a point).
 */
export type SkillSpawnAnchor = 'owner' | 'source' | 'target' | { context: string };

/**
 * A direction a spawn reads: world +z, an anchor's forward (an entity's root +z; a point has
 * none), from a point to an anchor, or between two anchors.
 */
export type SkillSpawnDirection =
  | { kind: 'world' }
  | { kind: 'forward'; of: SkillSpawnAnchor }
  | { kind: 'toward'; anchor: SkillSpawnAnchor }
  | { kind: 'between'; from: SkillSpawnAnchor; to: SkillSpawnAnchor };

/** One of a context's targets: an entity or a world point. */
export type SkillContextTarget = { entity: string } | { point: vec3 };

/**
 * How a find action picks its targets around its center, looking along its direction:
 * a point offset from the center in the look turned by `rotation` (FixedPointFinder); the main
 * character (the source of the chain); every hostile entity alive (`enemy` entities: the shape
 * a hit-box finder limits them to is not tested); the entities an anchor spawned, by their tags.
 */
export type SkillTargetFinder =
  | { kind: 'point'; offset: ReadonlyVec3; rotation: ReadonlyQuat }
  | { kind: 'mainCharacter' }
  | { kind: 'hostile' }
  // The ability entities `by` spawned that still live, carrying every one of `tags`
  // (OwnerSpawnedEntityFinder, TagValidator)
  | { kind: 'spawned'; by: SkillSpawnAnchor; tags: readonly number[] };

/**
 * Whether a branch takes its `then` actions: how many entities `of` names, a blackboard value,
 * a value of the cast, or the distance between two anchors (metres), compared with `than`.
 * `of` is an anchor (one entity, or a context's entities; a point counts none) or a find. A
 * distance to an anchor that stands nowhere holds for no comparison.
 */
export type SkillCondition = {
  compare: 'lt' | 'le' | 'gt' | 'ge' | 'eq';
  than: number;
} & (
  | {
      // The entities named, counted
      of:
        | { kind: 'anchor'; anchor: SkillSpawnAnchor }
        | { kind: 'find'; finder: SkillTargetFinder };
    }
  | {
      // A value of the blackboard of the character the chain began with
      // (EntityBlackboardComponent; 0 for one it does not hold)
      blackboard: string;
    }
  | {
      // A value of the current cast (SkillSpawnsComponent.values)
      value: string;
    }
  | {
      distance: { from: SkillSpawnAnchor; to: SkillSpawnAnchor };
    }
);

/** How a `value` action changes a value of the cast with its operand. */
export type SkillValueOperation =
  | 'assign'
  | 'add'
  | 'multiply'
  | 'divide'
  | 'floor'
  | 'ceil'
  | 'round';

/**
 * A point of a spawn: the anchor's point — a mount on its pose, a mount point of a weapon it
 * carries, or the target point — moved by `offset` metres, in the mount's rotation, in world
 * axes, or in the look along a direction.
 */
export interface SkillSpawnPoint {
  anchor: SkillSpawnAnchor;
  // On the anchor's pose (an entity with no skeleton has one node, its root, at 0); absent, the
  // anchor's root (the target is a point)
  mount: SkillEffectMount | undefined;
  // In place of `mount`: on the anchor's weapon `index` (SkillWeaponComponent), at its mount
  // point `point`; the anchor's root when it carries no such weapon
  weapon?: { index: number; point: string };
  offset: ReadonlyVec3;
  offsetIn: { kind: 'mount' } | { kind: 'world' } | { kind: 'look'; along: SkillSpawnDirection };
  // Put on the source's ground
  grounded: boolean;
}

/**
 * An entity a timeline spawns: it stands where it is born, or keeps to the source's mount it
 * `follows`, and casts `skill` while it lives.
 */
export interface SkillSpawnedEntity {
  id: string;
  // Seconds it lives unless finished first (Infinity: until finished)
  lifetime: number;
  // The gameplay tags it is born with, by id
  tags: readonly number[];
  follows?: SkillSpawnFollow;
}

/**
 * A mount of the source a spawned entity keeps to: it stays where it was born relative to the
 * mount, moving with it, and turning with it when `rotation`.
 */
export interface SkillSpawnFollow {
  mount: SkillEffectMount;
  rotation: boolean;
}

/**
 * The model a spawned entity shows, loaded: a registered glTF asset, whether it is posed from
 * a skeleton of its own, the graph its Animator plays and its scale.
 */
export interface SkillSpawnModel {
  assetId: string;
  skinned: boolean;
  program: AnimProgram | undefined;
  scale: number;
}

/**
 * A segment of a Bézier flight: its control point, a random point of the template's ranges
 * along the line from the start to the target (ProjectileMovePipelineBezier2D): at a ratio of
 * the way, turned by an angle (degrees) about the line, a radius off it (in metres, or in
 * multiples of the line's length when `scaledRadius`).
 */
export interface BezierMidPoint {
  ratio: readonly [number, number];
  angle: readonly [number, number];
  radius: readonly [number, number];
  scaledRadius: boolean;
}

/** How a projectile flies from its launch point to its target (ProjectileMovePipeline*). */
export type ProjectileMotion =
  | { kind: 'straight' }
  | { kind: 'parabola'; by: 'speedAndGravity'; gravity: number }
  | { kind: 'parabola'; by: 'vertexAndDuration'; travelDuration: number; vertexYOffset: number }
  | { kind: 'bezier'; mids: readonly BezierMidPoint[] };

export interface ProjectileTemplate {
  id: string;
  motion: ProjectileMotion;
  // Metres a second
  speed: number;
  // Of the flight's share of `finishDuration`: scales the speed
  speedCurve: Curve;
  // Of the launch distance (metres): scales the speed; absent, 1
  speedScaleWithDistance: Curve | undefined;
  // It finishes on reaching its target, or else after `finishDuration` seconds or
  // `finishDistance` metres flown
  finishOnReach: boolean;
  keepMoveOnReach: boolean;
  finishDuration: number;
  finishDistance: number;
  // The skill the projectile casts while it flies: its main and launch effects
  // (SkillSpawnLibrary.effects)
  skill: string;
}

export type SkillSpawnAction =
  | {
      kind: 'entity';
      // Seconds into the cast
      start: number;
      entity: SkillSpawnedEntity;
      // What it casts on being born; undefined, nothing
      skill: string | undefined;
      at: SkillSpawnPoint;
      // Where it looks (SpawnAbilityEntity.bornRotation), flattened onto the ground when
      // `clampToXZ`, then turned by `rotationOffset`
      facing: SkillSpawnDirection;
      clampToXZ: boolean;
      rotationOffset: ReadonlyQuat;
    }
  | {
      kind: 'projectile';
      start: number;
      projectile: ProjectileTemplate;
      from: SkillSpawnPoint;
      to: SkillSpawnPoint;
    }
  | {
      // The spawned entities `of` names are finished: the host itself, or those kept under a
      // name (FinishOwnerAction)
      kind: 'finish';
      start: number;
      of: SkillSpawnAnchor;
    }
  | {
      // Keeps under `key` the targets `finder` picks around `center` (its root or point, put
      // on the ground when `grounded`), looking along `direction` (FindTargetAction)
      kind: 'find';
      start: number;
      key: string;
      center: SkillSpawnAnchor;
      grounded: boolean;
      direction: SkillSpawnDirection;
      finder: SkillTargetFinder;
    }
  | {
      // Keeps under `key` the target `from` names, or with `placed` the place it stands at then,
      // which no longer moves with it (ConvertToTargetContext: None, ConvertEntityToPosition)
      kind: 'keep';
      start: number;
      key: string;
      from: SkillSpawnAnchor;
      placed?: boolean;
    }
  | {
      // A write to the host's own model's animation graph (SetAnimatorParamAction)
      kind: 'animator';
      start: number;
      set: AnimParamWrite;
    }
  | {
      // Shakes the active camera (CameraImpulseAction): set off at `at`, or the view itself
      // wherever the camera is
      kind: 'shake';
      start: number;
      impulse: CameraImpulse;
      at: SkillSpawnPoint | 'view';
    }
  | {
      // Changes a value of the cast (ModifyDynamicBlackboard), which later branches read
      kind: 'value';
      start: number;
      key: string;
      operation: SkillValueOperation;
      operand: number;
    }
  | {
      // Runs `then` when every condition holds, `else` otherwise, at once and in order
      // (IfElseAction)
      kind: 'branch';
      start: number;
      when: readonly SkillCondition[];
      then: readonly SkillSpawnAction[];
      else: readonly SkillSpawnAction[];
    };

/**
 * What every entity a character's skills spawn casts, shared by the whole chain: their spawn
 * actions and effect actions by skill (resolved on the host's root), the effects those play, the
 * models they show by entity id, and how long each skill runs.
 */
export interface SkillSpawnLibrary {
  spawns: ReadonlyMap<string, readonly SkillSpawnAction[]>;
  effects: ReadonlyMap<string, readonly SkillEffectAction[]>;
  loaded: Map<string, LoadedSkillEffect>;
  models: Map<string, SkillSpawnModel>;
  // Seconds
  durations: ReadonlyMap<string, number>;
  // By skill id, the values a cast of it starts with, for the keys its `value` actions write
  values: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

export interface SkillSpawnsProps {
  bySkill: ReadonlyMap<string, readonly SkillSpawnAction[]>;
  library: SkillSpawnLibrary;
  // By skill id, where a cast with no target aims: metres in the host's root frame
  // (Skill._GetDummyTargetHandle). A skill not here has no target.
  aims?: ReadonlyMap<string, ReadonlyVec3>;
}

/**
 * The entities and projectiles a host's skills spawn (SkillSpawnSystem spawns them as the cast
 * its SkillCastComponent reports plays), and the point its current cast targets.
 */
export class SkillSpawnsComponent extends Component {
  static componentName = 'SkillSpawns';

  bySkill: ReadonlyMap<string, readonly SkillSpawnAction[]> = new Map();
  library: SkillSpawnLibrary = EMPTY_LIBRARY;
  aims: ReadonlyMap<string, ReadonlyVec3> = new Map();
  // The cast last seen and the indices into its skill's actions that have started
  cast = 0;
  skill: string | undefined = undefined;
  started = new Set<number>();
  // The current cast's target point in world space; undefined, it has none
  target: vec3 | undefined = undefined;
  // The current cast's context targets, by name
  context = new Map<string, SkillContextTarget[]>();
  // The current cast's values, by key
  values = new Map<string, number>();

  constructor(props: SkillSpawnsProps) {
    super(SkillSpawnsComponent.componentName);
    this.assign(props);
  }

  recreate(props: SkillSpawnsProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.library = EMPTY_LIBRARY;
    this.aims = new Map();
    this.cast = 0;
    this.skill = undefined;
    this.started = new Set();
    this.target = undefined;
    this.context = new Map();
    this.values = new Map();
  }

  private assign(props: SkillSpawnsProps): void {
    this.bySkill = props.bySkill;
    this.library = props.library;
    this.aims = props.aims ?? new Map();
  }
}

const EMPTY_LIBRARY: SkillSpawnLibrary = {
  spawns: new Map(),
  effects: new Map(),
  loaded: new Map(),
  models: new Map(),
  durations: new Map(),
  values: new Map(),
};
