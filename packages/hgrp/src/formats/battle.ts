// `<character>/battle.json` (hgrp-cook battle): the world side of a character — what its skills
// do on their timelines, what they spawn, where its effects mount — cooked from the export's
// `battle/` folder into the engine's terms. The file carries only what the readers act on, every
// field typed:
//
// - enums travel as names (lower camel case of the export's own: `sourceToTarget`), never as
//   numbers;
// - positions and rotations are in the engine's frame (the x mirror of frames.ts applied by the
//   cook), as `[x, y, z]` and `[x, y, z, w]`;
// - a number a skill's blackboard may hold instead is an `HGRPValue`;
// - timeline positions are frames of the skill's clock (`HGRPSkill.frameRate`), exact integers
//   the readers turn into seconds; durations the data authors in seconds stay seconds.
//
// What the engine does not model is not dropped where it changes what an action does: the field
// that says so stays (a flag, a name), and the reader leaves the action out with the reason.

import type { UnityCurveKeys } from './curve';

/** The battle.json schema these types describe; the cook writes the same number. */
export const HGRP_BATTLE_SCHEMA = 13;

/** A position or direction in the engine's frame. */
export type HGRPVec3 = [number, number, number];
/** A rotation quaternion in the engine's frame. */
export type HGRPQuat = [number, number, number, number];

/** A number, or the key of the skill's blackboard entry holding it. */
export type HGRPValue = number | { key: string };

/** A curve. */
export type HGRPCurve = UnityCurveKeys;

// An Animator parameter write: the parameter by Animator.StringToHash (unsigned), its value
export interface HGRPAnimatorParameterWrite {
  hash: number;
  type: 'Float' | 'Int' | 'Bool' | 'Trigger';
  value: number | boolean;
}

/**
 * Whom or where an action refers to, resolved per cast: the entity casting the skill (`owner`),
 * the character at the root of the spawn chain (`source`), the main character, the cast's input
 * target (`target`), the targets kept under a context key, a search made on the spot, or one the
 * engine has no name for.
 */
export type HGRPTarget =
  | { kind: 'owner' }
  | { kind: 'source' }
  | { kind: 'mainCharacter' }
  | { kind: 'target' }
  | { kind: 'context'; key: string }
  | { kind: 'search'; search: HGRPSearch }
  | { kind: 'other'; name: string };

/** A target that is not a search (a search's own center, owner and target). */
export type HGRPPlainTarget = Exclude<HGRPTarget, { kind: 'search' }>;

/** A mount: a MountPoint of the host by name, or a WeaponMountPoint of a weapon it carries. */
export type HGRPMountRef = { point: string } | { weapon: number; point: string };

/**
 * A direction (DirectionType `type`) from a source to a target: the caller's pair, or `between`
 * when it names its own; `invert` swaps them. `betweenMounts` when it runs between mount points
 * rather than the entities, `clampToXZ` when it is flattened.
 */
export interface HGRPDirection {
  type: string;
  between: { from: HGRPTarget; to: HGRPTarget } | null;
  betweenMounts: boolean;
  invert: boolean;
  clampToXZ: boolean;
}

/** What a selector finds. */
export type HGRPFinder =
  | { kind: 'fixedPoint'; offset: HGRPVec3; rotation: HGRPQuat; snapToNavmesh: boolean }
  | { kind: 'team' }
  | { kind: 'mainTarget' }
  | { kind: 'allEnemies' }
  // The hit volumes searched, each placed on its own reference
  | { kind: 'hitBox'; faction: string; shapes: HGRPHitShape[] }
  // Objects the selector's owner spawned, of these ObjectTypes (names)
  | { kind: 'spawned'; objects: string[] }
  | { kind: 'none' }
  | { kind: 'other'; name: string };

/**
 * A hit box's volume, metres, in the frame of what `positionRef` names (0 with no mount: the
 * caster's root; 0 with a mount: that mount point, as `WepR`; the other values are not exported
 * by name) turned by `directionRef`'s. A box spans `size` about `offset`; a cylinder `radius`
 * and `height`, a sector of it when `angle` (degrees) is set; a sphere `radius`. `castDirection`
 * is the hit's direction class (not exported by name), null when the shape has none.
 */
export interface HGRPHitShape {
  kind: 'box' | 'cylinder' | 'sphere';
  positionRef: number;
  positionMount: string;
  directionRef: number;
  directionMount: string;
  offset: HGRPVec3;
  rotation: HGRPQuat;
  size: [HGRPValue, HGRPValue, HGRPValue];
  radius: HGRPValue;
  innerRadius: HGRPValue;
  outerRadius: HGRPValue;
  height: HGRPValue;
  angle: HGRPValue | null;
  maxHeight: HGRPValue | null;
  castDirection: number | null;
}

/** What a selector keeps of what it found. */
export type HGRPValidator =
  | { kind: 'mainCharacter' }
  // A tag query: its type (not exported by name) over these tag ids
  | { kind: 'tags'; queryType: number; tags: number[] }
  | { kind: 'other'; name: string };

/**
 * A search for targets made on the spot: around `center` (on the ground when `centerToGround`;
 * on its mount point `centerMount`, by name), by a selector owned by `owner`, looking along
 * `direction` toward `target`.
 */
export interface HGRPSearch {
  center: HGRPPlainTarget;
  centerMount: string | null;
  centerToGround: boolean;
  owner: HGRPPlainTarget;
  target: HGRPPlainTarget;
  direction: HGRPDirection;
  finder: HGRPFinder;
  validators: HGRPValidator[];
  // The selector's post-processors, by name
  postProcessors: string[];
}

export type HGRPCompare = 'lt' | 'le' | 'gt' | 'ge' | 'eq';

/** A condition an action's branch, jump or listener is gated by. */
export type HGRPCondition =
  | {
      kind: 'entityCount';
      of: HGRPTarget;
      // Counting hittable targets only
      hittable: boolean;
      compare: HGRPCompare | string;
      than: number;
    }
  | { kind: 'compare'; a: HGRPValue; compare: HGRPCompare | string; b: HGRPValue }
  | {
      kind: 'distance';
      from: HGRPTarget;
      to: HGRPTarget;
      distance: number;
      lessThan: boolean;
      // Counting the target's radius, or measuring to hittable objects
      targetRadius: boolean;
      hittable: boolean;
    }
  | { kind: 'mainCharacter'; of: HGRPTarget }
  // How many stacks of these buffs (by id, or by tag) `of` holds, compared with `value`
  | {
      kind: 'buffStack';
      of: HGRPTarget;
      buffs: string[];
      tags: number[];
      compare: HGRPCompare | string;
      value: HGRPValue;
    }
  // Whether the event's context names one of these buffs (by id, or by tag)
  | { kind: 'buffInContext'; buffs: string[]; tags: number[] }
  | { kind: 'skillCameraFree' }
  | { kind: 'other'; name: string };

/**
 * An effect played by an action or a projectile: what it is (`asset`: the export's resolution of
 * `name` — a VFX prefab, an entity VFX, or none), where it mounts and how it moves, turns,
 * offsets and lets go.
 */
export interface HGRPEffect {
  name: string | null;
  asset: 'prefab' | 'entityVfx' | null;
  // BattleEffectType, EffectMoveType
  type: string;
  move: string;
  mount: HGRPMountRef;
  // EffectRotType, and the mount it turns with
  rotation: string;
  rotationMount: HGRPMountRef;
  // EffectDirectionType it looks along; reversed
  direction: string;
  directionReversed: boolean;
  useTargetRotation: boolean;
  offset: HGRPVec3;
  // OffsetDir the offset runs along; reversed
  offsetAlong: string;
  offsetReversed: boolean;
  selfRotation: HGRPQuat;
  scale: HGRPVec3;
  // The offset, rotation or scale comes from a blackboard
  fromBlackboard: boolean;
  grounded: boolean;
  followGrounded: boolean;
  // Anchored to the camera's viewport
  viewport: boolean;
  release: {
    byAction: boolean;
    interruptTime: number;
    unpackPosition: boolean;
    unpackRotation: boolean;
    // Seconds after the release the effect stops following its mount's point, its rotation
    positionDelay: number;
    rotationDelay: number;
  };
}

/** A launch's end: `offset` from `mount` of `at`, along the DirectionType `along`. */
export interface HGRPLaunchPoint {
  at: HGRPTarget;
  mount: HGRPMountRef;
  offset: HGRPVec3;
  along: string;
  // The data scatters it at random
  random: boolean;
}

// One timeline action of a skill, on the skill's frame clock (`HGRPSkill.frameRate`). Frames
// are [start, end): an action is active while start <= frame < end.
export type HGRPSkillAction = { start: number; end: number } & (
  | {
      kind: 'animation';
      // Montage name in `HGRPBattle.montages`
      montage: string;
      blendDuration: number;
      playbackSpeed: number;
      startTime: number;
    }
  | {
      // A command given in this window is held and cast when the skill allows: the command
      // (BattleCommandType) and the skill it casts
      kind: 'comboCache';
      mappings: { command: string; skill: string }[];
    }
  | {
      // These skills may interrupt this one in this window
      kind: 'allowNext';
      skills: string[];
    }
  | {
      kind: 'effect';
      effect: HGRPEffect;
      // Where it plays and whose it is
      target: HGRPTarget;
      source: HGRPTarget;
    }
  | {
      // From `start` the weapon `weapon` (or every weapon) shows or hides
      kind: 'weaponVisible';
      weapon: number | 'all';
      visible: boolean;
    }
  | {
      // At `start` the weapon `weapon`'s own Animator gets `set`; at `end` it gets `onEnd`, and
      // `onInterrupt` when the cast stops before `end`
      kind: 'weaponAnimation';
      weapon: number;
      set: HGRPAnimatorParameterWrite;
      onEnd: HGRPAnimatorParameterWrite | null;
      onInterrupt: HGRPAnimatorParameterWrite | null;
    }
  | {
      // A write to the caster's own Animator at `start`, and `onEnd` at `end`
      kind: 'animatorParam';
      set: HGRPAnimatorParameterWrite;
      onEnd: HGRPAnimatorParameterWrite | null;
    }
  | {
      // From `start` to `end` the weapon `weapon` mounts on these MountPoints in the idle /
      // fight state; null leaves that state's own
      kind: 'weaponMount';
      weapon: number;
      idle: string | null;
      fight: string | null;
    }
  | {
      // The hit frames, and the damage type of each damage the hit deals ('physical', 'fire',
      // 'pulse', 'cryst', 'natural', ...)
      kind: 'damage';
      types: string[];
      // Whom it hits, and the sound events (`HGRPSounds.events`) heard where each is hit
      target: HGRPTarget;
      sounds: string[];
    }
  | {
      // `event` (`HGRPSounds.events`) sounds from `start`, at the mount point `mount` of `target`.
      // Ended within `interrupt` seconds it is cut short over `interruptFade`; ended later it stops
      // over `stopFade`, or rings out (null)
      kind: 'sound';
      event: string;
      target: HGRPTarget;
      mount: string;
      stopFade: number | null;
      interrupt: number;
      interruptFade: number;
    }
  | {
      // `target` says a line of `trigger` (`HGRPVoices.triggers`); an interruption within
      // `interrupt` seconds cuts it short
      kind: 'voice';
      trigger: string;
      target: HGRPTarget;
      interrupt: number;
    }
  | {
      // A camera shake an impact sets off (a Cinemachine impulse definition). `amplitude` is its
      // gain (its sign the first swing's way), `frequency` its rate's, `signal` the shake's key
      // in `HGRPBattle.cameraSignals` (null: none); `legacy` for the legacy impulse kind, the one
      // these fields describe. `shake2D` shakes the view wherever the camera is; otherwise it
      // starts at `offset` from the mount point `mount` and reaches the camera in full within
      // `radius` metres, fading over `dissipation.distance` further. `repeat` loops a fixed
      // signal over the envelope or stretches it to fit (null: a mode the cook does not name);
      // `randomize` starts a noise anywhere along it.
      kind: 'cameraImpulse';
      amplitude: number;
      frequency: number;
      duration: number;
      signal: string | null;
      legacy: boolean;
      shake2D: boolean;
      randomize: boolean;
      repeat: 'stretch' | 'loop' | null;
      // Seconds; a shape (0..1 of its stretch) of null eases exponentially
      envelope: {
        attack: number;
        sustain: number;
        decay: number;
        attackShape: UnityCurveKeys | null;
        decayShape: UnityCurveKeys | null;
        holdForever: boolean;
        scaleWithImpact: boolean;
      };
      radius: number;
      dissipation: { mode: 'linear' | 'soft' | 'exponential' | null; distance: number };
      mount: string;
      offset: HGRPVec3;
    }
  | {
      // An ability entity (`HGRPBattle.abilityEntities`) is born, casting `skill` (null: none),
      // on the mount point `mount` of `at`, `offset` from it
      kind: 'spawn';
      entity: string;
      skill: string | null;
      at: HGRPTarget;
      mount: string;
      offset: HGRPVec3;
      // The offset runs along a direction; born on the closest mesh point; turned from a bone
      offsetAlongDirection: boolean;
      onClosestMeshPoint: boolean;
      turnedFromBone: boolean;
      // Which way it faces: a born rotation by name, or a direction
      facing: { rotation: string } | { direction: HGRPDirection };
      clampToXZ: boolean;
      rotationOffset: HGRPQuat | null;
      // Its lifetime, overriding the template's
      lifetime: HGRPValue | null;
      // It dies when the action ends
      diesWithAction?: boolean;
      // The context key later actions find it under
      keptAs?: string | null;
    }
  | {
      // A projectile (`HGRPBattle.projectiles`) is launched from one point to another
      kind: 'projectile';
      projectile: string;
      from: HGRPLaunchPoint;
      to: HGRPLaunchPoint;
      // The values the launch hands the projectile's blackboard: a number, a key of the skill's
      // blackboard, or null for one that is not a number
      handed: { key: string; value: HGRPValue | null }[];
      // The skills the projectile casts on launch, hit, block, reach, finish
      casts: { launch: boolean; hit: boolean; block: boolean; reach: boolean; finish: boolean };
      // The skill it casts on each body it hits, and the one where it reaches its target
      hitSkill: string | null;
      reachSkill: string | null;
    }
  | {
      // The entity `of` names is finished
      kind: 'finishOwner';
      of: HGRPTarget;
    }
  | {
      // The skill camera `key` (`HGRPBattle.cameras`) takes the view for `duration` seconds,
      // easing out over `easeOut`; the yaw it leaves the view at
      kind: 'camera';
      key: string;
      duration: number;
      easeOut: number;
      followPosition: boolean;
      followRotation: boolean;
      yaw:
        | { kind: 'previous' }
        | { kind: 'animated' }
        | { kind: 'custom'; degrees: number }
        | { kind: 'other'; value: number };
    }
  | {
      // From `start` to `end` the camera sees only the caster and its effects
      kind: 'ultimateShow';
    }
  | {
      // From `start` the target's `what` is shown (`show`) or hidden, put back at `end` when
      // `revert`: everything it draws (`all`, `allBattle`), only its own model (`model`), only
      // its effects (`effects`), or one mesh group of its model (`modelPart`, group `part`)
      kind: 'showHide';
      what: 'all' | 'model' | 'effects' | 'modelPart' | 'allBattle' | null;
      part: number;
      show: boolean;
      revert: boolean;
      target: HGRPTarget;
    }
  | {
      // From `start` time runs at the scale `curve` (null: the global table's `curveKey` curve,
      // which the set does not carry) gives at the instance's elapsed time over `duration`,
      // clamped to [0, 1], for `duration` seconds or, `finishByAction`, until the action ends:
      // for every entity but `ignore` (`global`), or for `affect` (`entity`)
      kind: 'timeDilation';
      layer: 'global' | 'entity' | null;
      duration: HGRPValue;
      curve: HGRPCurve | null;
      curveKey: string | null;
      finishByAction: boolean;
      ignore: HGRPTarget[];
      affect: HGRPTarget[];
    }
  | {
      // From `start` the attacker, the targets or both run at the scale the curve gives over
      // `duration` seconds: `curve`, or the global table's `curveKey` curve (null curve)
      kind: 'hitStop';
      affect: 'attacker' | 'target' | 'both' | null;
      duration: number;
      curve: HGRPCurve | null;
      curveKey: string | null;
      attacker: HGRPTarget;
      target: HGRPTarget;
    }
  | {
      // The targets a search finds are kept under `key`
      kind: 'findTarget';
      key: string;
      search: HGRPSearch;
    }
  | {
      // The targets `from` names are kept under `key`, as they are (`keeps`), as the places they
      // stand at (`toPosition`) or transformed some other way
      kind: 'convertTarget';
      key: string;
      from: HGRPTarget;
      keeps: boolean;
      toPosition: boolean;
    }
  // What a hit does to the targets it reaches, at its frames (the hit reactions): thrown up,
  // blown off, knocked or taken down, pushed back, pulled. Seconds and metres
  | {
      // Thrown up to `height`, kept aloft `duration`; `forced` throws a target that would
      // otherwise resist it; `speedFactor` how much faster than its own the rise is
      kind: 'airborne';
      target: HGRPTarget;
      forced: boolean;
      height: HGRPValue;
      duration: HGRPValue;
      speedFactor: number;
    }
  | {
      // Thrown straight up to `height`, kept aloft `duration`
      kind: 'launchUpward';
      target: HGRPTarget;
      height: HGRPValue;
      duration: HGRPValue;
    }
  | {
      // As a crush, of a target that need not go down
      kind: 'blowOff';
      target: HGRPTarget;
      distance: HGRPValue;
      distanceRandom: HGRPValue;
      height: HGRPValue | null;
      direction: HGRPDirection;
      duration: HGRPValue;
    }
  | {
      // Blown off `distance` (give or take `distanceRandom`) along `direction`, rising `height`
      // (null: the reaction's own arc), down for `duration`
      kind: 'crush';
      target: HGRPTarget;
      distance: HGRPValue;
      distanceRandom: HGRPValue;
      height: HGRPValue | null;
      direction: HGRPDirection;
      duration: HGRPValue;
    }
  | {
      // Knocked off its feet for `duration`, held `immobilized` after
      kind: 'knockDown';
      target: HGRPTarget;
      forced: boolean;
      duration: HGRPValue;
      immobilized: number;
    }
  | {
      // Brought down where it stands for `duration`, held `immobilized` after
      kind: 'takeDown';
      target: HGRPTarget;
      duration: HGRPValue;
      immobilized: number;
    }
  | {
      // Pushed `distance` over `duration` along `direction`, whose source is `from`; `distanceCurve`: the distance
      // follows a curve the contract does not carry
      kind: 'pushBack';
      target: HGRPTarget;
      from: HGRPTarget;
      direction: HGRPDirection['type'];
      distance: HGRPValue;
      duration: HGRPValue;
      distanceCurve: boolean;
    }
  | {
      // Pulled toward `destination` at `speed` m/s for `duration` (`infinite`: until the action
      // ends it); `fixedDistance` moves it a set distance rather than to the destination
      kind: 'pull';
      target: HGRPTarget;
      destination: HGRPTarget;
      speed: HGRPValue;
      duration: number;
      infinite: boolean;
      fixedDistance: boolean;
    }
  | {
      // From `start` the skill can be interrupted (by movement, another skill) even within its
      // exclusive time
      kind: 'canInterrupt';
    }
  | {
      // The timeline goes on from `dest` when every condition holds (none: always)
      kind: 'jump';
      dest: number;
      conditions: HGRPCondition[];
    }
  | {
      // From `start` the slot casts `skill` — for `duration` seconds ('specificTime'), for good
      // ('infinite'), or until the action's window ends ('finishByAction'); then it casts
      // `revertTo` again (null: what it cast before)
      kind: 'changeSkill';
      slot: 'NormalSkill' | 'ComboSkill' | 'UltimateSkill';
      skill: string;
      lifeTime: 'specificTime' | 'infinite' | 'finishByAction';
      duration: HGRPValue;
      revertTo: string | null;
    }
  | {
      // From `start` to `end` the caster moves the way the player asks, for `duration` seconds,
      // at `speed` (a value, or a curve over the share of the duration) × `speedScale`, facing
      // its move when `faceMove`, turning at `turnSpeed` degrees per second when it overrides
      // the rate; `withRootMotion` steers the clips' own travel instead
      kind: 'receiveMoveInput';
      duration: HGRPValue;
      speed:
        | { kind: 'fixed'; value: HGRPValue }
        | { kind: 'curve'; curve: HGRPCurve }
        | { kind: 'other'; type: number };
      speedScale: HGRPValue;
      faceMove: boolean;
      turnSpeed: HGRPValue | null;
      withRootMotion: boolean;
    }
  | {
      // From `start` to `end`, each listener's actions run when the caster hears its ability
      // event (AbilitySystem.Event, by name) and its conditions hold
      kind: 'listen';
      listeners: {
        event: string;
        conditions: HGRPCondition[];
        actions: HGRPTimelineAction[];
      }[];
    }
  | {
      // `held`: the buffs are finished as the action ends, whatever their own length
      kind: 'createBuff';
      buffs: string[];
      held: boolean;
    }
  | {
      kind: 'finishBuff';
      buffs: string[];
    }
  | {
      // The skill's blackboard value `key` changed by `operation` (null: one the cook does not
      // name) with `value`, or with a value computed from a target (`computed`)
      kind: 'setValue';
      key: string;
      operation: 'assign' | 'add' | 'multiply' | 'divide' | 'floor' | 'ceil' | 'round' | null;
      value: HGRPValue;
      computed: boolean;
    }
  | {
      // A branch the cook cannot decide: `then` runs when every condition holds, `else`
      // otherwise, at once at `start`
      kind: 'branch';
      conditions: HGRPCondition[];
      then: HGRPTimelineAction[];
      else: HGRPTimelineAction[];
    }
  | {
      // From `start` to `end`, `actions` run on each target `shape` about `root` reaches, at
      // most `perTarget` times each (null: every time); the volume `follows` its root or stays
      // where it opened
      kind: 'aura';
      root: HGRPTarget;
      follows: boolean;
      perTarget: number | null;
      shape: HGRPHitShape;
      actions: HGRPTimelineAction[];
    }
);

// Actions taken from a branch the cook decided (one that only asks whether the caster is the
// main character) carry `mainCharacterBranch`
export type HGRPTimelineAction = HGRPSkillAction & { mainCharacterBranch?: true };

export interface HGRPSkill {
  // Timeline frames per second
  frameRate: number;
  durationFrame: number;
  // The time the skill takes no interruption for, a frame of the cooked timeline (like an
  // action's), not a count of frames played
  exclusiveFrame: number;
  // The skill's blackboard: each entry's value as the skill data sets it; a dynamic one is set
  // at run time (by level, potential, ...)
  blackboard: Record<string, { value: number; dynamic: boolean }>;
  // Where a cast with no target aims, in the caster's root frame; null when it cannot cast
  // without one
  dummyAim: HGRPVec3 | null;
  // The timeline actions above, those of the main character's branches and the branches left
  // to the runtime, by start frame
  actions: HGRPTimelineAction[];
}

export interface HGRPMontageClip {
  clip: string;
  // The clip folder holding it, as the asset manifest names folders (`laevat`, `_common/lady`)
  folder: string | null;
  length: number;
  humanoid: boolean;
  // The clip's loopTime: played past its end it wraps rather than holding its last frame
  loop: boolean;
}

export interface HGRPMontage {
  kind: 'clip' | 'sequence';
  // `main` for a clip montage; `start` / `loop` / `end` for a sequence
  clips: Record<string, HGRPMontageClip>;
}

/** A mode of the character: what it maps while it is on. */
export interface HGRPMode {
  id: string;
  layer: string;
  // The attack list it plays (null: it keeps the character's)
  attacks: string[] | null;
  // The skills it maps commands (BattleCommandType names) to (null: it keeps the character's)
  commands: { command: string; skill: string }[] | null;
  // The model it draws the character with (null: the character's own)
  model: string | null;
  // The stand and the dashes (forward, back, left, right) of the mode's own Animator states,
  // where it has them
  locomotion: {
    stand: HGRPMontageClip;
    dashes: Partial<Record<'f' | 'b' | 'l' | 'r', HGRPMontageClip>>;
  } | null;
}

// A MountPoint placed on the converted glb (hgrp-cook vfx-mounts `place`)
export interface HGRPMountSocket {
  // The glb node, by its path of names below the scene ('' = the scene's first root)
  node: string;
  // From that node's frame to the Unity node's (the frame an effect is authored in), column-major 4x4
  socket: number[];
}

/**
 * A camera shake's raw signal: a fixed signal's curves over `duration` seconds (null: that axis
 * stays), or a noise's octaves.
 */
export type HGRPCameraSignal =
  | {
      kind: 'fixed';
      duration: number;
      x: UnityCurveKeys | null;
      y: UnityCurveKeys | null;
      z: UnityCurveKeys | null;
    }
  | { kind: 'noise'; position: HGRPNoiseOctave[]; orientation: HGRPNoiseOctave[] };

export type HGRPNoiseOctave = Record<
  'x' | 'y' | 'z',
  { frequency: number; amplitude: number; constant: boolean }
>;

/** An ability entity template. */
export interface HGRPAbilityEntity {
  // Seconds, a key of the spawning skill's blackboard, or for as long as it is not finished
  lifetime: HGRPValue | 'endless';
  // AbilityEntityMoveType
  move: string;
  // What a `followMountPoint` entity keeps to: the base entity (by name), its MountPoint, and
  // whether it turns with it
  follow: { base: string; mount: string; rotation: boolean } | null;
  hasModel: boolean;
  // The gameplay tags it is born with, by id
  tags: number[];
}

/** A projectile's move. */
export interface HGRPProjectileMotion {
  // ProjectileMoveType
  type: string;
  speed: HGRPValue;
  speedCurve: HGRPCurve;
  speedScaleWithDistance: HGRPCurve | null;
  parabola:
    | { by: 'speedAndGravity'; gravity: HGRPValue }
    | { by: 'vertexAndDuration'; travelDuration: HGRPValue; vertexYOffset: HGRPValue }
    | null;
  // The middle points of a Bezier move (one for 2D, two for 3D)
  bezier: HGRPBezierPoint[];
}

export interface HGRPBezierPoint {
  preset: boolean;
  ratio: [HGRPValue, HGRPValue];
  angle: [HGRPValue, HGRPValue];
  radius: [HGRPValue, HGRPValue];
  scaledRadius: boolean;
}

/** A projectile template. */
export interface HGRPProjectile {
  // It moves in segments (only the first's motion is here)
  segmented: boolean;
  motion: HGRPProjectileMotion | null;
  finishDuration: HGRPValue;
  finishDistance: HGRPValue;
  finishOnReach: boolean;
  keepMoveOnReach: boolean;
  // Metres about it in which it hits
  radius: HGRPValue;
  // The sound events it sets off: as it starts, all along its flight, on a hit, where it reaches its
  // target and as it ends
  sounds: Record<'launch' | 'loop' | 'hit' | 'reach' | 'finish', string | null>;
  // Its main effects finish before its flight does
  mainEffectsFinishEarly: boolean;
  effects: Record<'main' | 'launch' | 'reach' | 'hit' | 'block' | 'finish', HGRPEffect[]>;
}

export interface HGRPBattle {
  schemaVersion: typeof HGRP_BATTLE_SCHEMA;
  // The entity template's id (`chr_0038_purrche`): the key of per-character gameplay settings
  templateId: string;
  // The `_common/<clipSet>` locomotion set of the character's body type
  clipSet: string;
  // The per-character gait speed multipliers and the collision body (metres); null without
  movement: {
    speedMultipliers: { walk: number; run: number; sprint: number };
    body: { height: number; radius: number } | null;
  } | null;
  // The mount points on the converted glb: the model root (MountPoint.None / ModelRoot), and each
  // that names a node; null with the reason in `unplaced` where the glb lacks the node (the
  // template is the world model's). Null when the cook found no converted glb.
  mountSockets: {
    root: HGRPMountSocket;
    byMountPoint: Record<string, HGRPMountSocket | null>;
    unplaced: Record<string, string>;
  } | null;
  // The skills the character's commands and lists start from
  bundle: {
    attacks: string[];
    skill: string | null;
    comboSkill: string | null;
    ultimate: string | null;
    dodge: string | null;
    // Every attack, active and passive skill the character holds
    held: string[];
    // The plunging attack's start and end skills, the seconds its start lasts before the fall,
    // and its own fall speed (null: the world's)
    plunge: { start: string; end: string; startDuration: number; speed: number | null } | null;
  };
  modes: HGRPMode[];
  // The entity blackboard's defaults
  entityBlackboard: Record<string, number>;
  // The buffs that switch modes while they last, by id: the modes, and whether the buff lasts
  // until it is finished
  modeBuffs: Record<string, { modes: string[]; endless: boolean }>;
  // The mesh groups of the model, by group id: the nodes of each in the converted model
  modelParts: Record<string, string[]>;
  // The buffs that show or hide mesh groups of a target's model while they are on, by id: each
  // group `part` shown (`show`) or hidden, put back as the buff ends when `revert`; the buff's
  // own length in seconds (null: until it is finished) and the buffs it creates as it finishes.
  // `effects` play for as long as the buff is on: what its groups appear and leave in
  partBuffs: Record<
    string,
    {
      parts: { part: number; show: boolean; revert: boolean; target: HGRPTarget }[];
      effects: { effect: HGRPEffect; target: HGRPTarget; source: HGRPTarget }[];
      seconds: HGRPValue | null;
      then: string[];
    }
  >;
  skills: Record<string, HGRPSkill>;
  // The montages the skills' animation actions play
  montages: Record<string, HGRPMontage>;
  abilityEntities: Record<string, HGRPAbilityEntity>;
  projectiles: Record<string, HGRPProjectile>;
  // Skill camera key -> its clip and the cooked track, a path in the character folder; a key the
  // export names no clip for is not here
  cameras: Record<string, { clip: string; track: string }>;
  // The shake signals the skills' camera impulses name, by key
  cameraSignals: Record<string, HGRPCameraSignal>;
}
