// `<character>/battle.json` (hgrp-cook battle): the world side of a character, cooked from
// the export's `battle/` folder. Raw data stays in the export's own field names (`data`, `bundle`,
// `movement.data`); the viewer interprets it where it is consumed.

// An Animator parameter write: the parameter by Animator.StringToHash (unsigned), its value
export interface HGRPAnimatorParameterWrite {
  hash: number;
  type: 'Float' | 'Int' | 'Bool' | 'Trigger';
  value: number | boolean;
}

// One timeline action of a skill, on the skill's frame clock (`HGRPSkill.frameRate`). Frames
// are [start, end): an action is active while start <= frame < end.
export type HGRPSkillAction =
  | {
      kind: 'animation';
      start: number;
      end: number;
      // Montage name in `HGRPBattle.montages`
      montage: string;
      // PlayAnimationWithStep: the montage plays in steps the skill drives
      withStep: boolean;
      blendDuration: number;
      blendOut: number;
      duration: number;
      playbackSpeed: number;
      startTime: number;
      exitToIdle: boolean;
    }
  | {
      // ComboCacheAction: a command given in this window is held and cast when the skill allows
      kind: 'comboCache';
      start: number;
      end: number;
      // ComboCacheAction.Data.mappingDataList verbatim: `cmdType` (BattleCommandType), `skillId`, ...
      mappings: { cmdType: number; skillId: string; [field: string]: unknown }[];
    }
  | {
      // AllowNextSkillAction: these skills may interrupt this one in this window
      kind: 'allowNext';
      start: number;
      end: number;
      skills: string[];
    }
  | {
      kind: 'effect';
      start: number;
      end: number;
      // effectActionCfg.effectName: a `_vfx` library effect (or entity VFX, see HGRPBattle.effects)
      effect: string | undefined;
      // EffectAction.EffectActionData verbatim, minus the action header fields
      data: Record<string, unknown>;
    }
  | {
      // CharWeaponVisibleAction: from `start` the weapon `data.weaponIndex` (or every weapon,
      // `data.includeAllWeapons`) shows or hides, `data.visible`
      kind: 'weaponVisible';
      start: number;
      end: number;
      data: Record<string, unknown>;
    }
  | {
      // CharWeaponAnimationAction: at `start` the weapon `weapon`'s own Animator gets `set`; at
      // `end` it gets `onEnd`, and `onInterrupt` when the cast stops before `end`
      kind: 'weaponAnimation';
      start: number;
      end: number;
      weapon: number;
      set: HGRPAnimatorParameterWrite;
      onEnd: HGRPAnimatorParameterWrite | null;
      onInterrupt: HGRPAnimatorParameterWrite | null;
    }
  | {
      // SetAnimatorParamAction: a write to the caster's own Animator at `start`, and `onEnd`
      // at `end`
      kind: 'animatorParam';
      start: number;
      end: number;
      set: HGRPAnimatorParameterWrite;
      onEnd: HGRPAnimatorParameterWrite | null;
    }
  | {
      // ModifyWeaponMountPoint: from `start` to `end` the weapon `weapon` mounts on these
      // MountPoints (enum values) in the idle / fight state; null leaves that state's own
      kind: 'weaponMount';
      start: number;
      end: number;
      weapon: number;
      idle: number | null;
      fight: number | null;
    }
  | {
      // DamageAction: the hit frames
      kind: 'damage';
      start: number;
      end: number;
    }
  | {
      // CameraImpulseAction: a camera shake an impact sets off. `amplitude` is its gain (its sign
      // the first swing's way), `frequency` its rate's, `signal` the shake curve's asset name,
      // `radius` metres within which it reaches the camera; it starts at a mount point offset
      kind: 'cameraImpulse';
      start: number;
      end: number;
      amplitude: number;
      frequency: number;
      duration: number;
      signal: string;
      radius: number;
      mountPoint: number;
      offset: { x: number; y: number; z: number };
    }
  | {
      // SpawnAbilityEntity: an ability entity (`HGRPBattle.abilityEntities`) is born, casting
      // `skill` ('' casts none)
      kind: 'spawn';
      start: number;
      end: number;
      entity: string;
      skill: string;
      data: Record<string, unknown>;
    }
  | {
      // LaunchProjectile: a projectile (`HGRPBattle.projectiles`) is launched
      kind: 'projectile';
      start: number;
      end: number;
      projectile: string;
      data: Record<string, unknown>;
    }
  | {
      // FinishOwnerAction: the entity `data.owner` names is finished
      kind: 'finishOwner';
      start: number;
      end: number;
      data: Record<string, unknown>;
    }
  | {
      // AnimatedCameraAction: the skill camera `key` (`HGRPBattle.cameras`) takes the view
      kind: 'camera';
      start: number;
      end: number;
      key: string;
      // AnimatedCameraAction verbatim, minus the action header fields: duration, easeOut,
      // easeOutTime, followPosition, followRotation, horizontalInheritType, ...
      data: Record<string, unknown>;
    }
  | {
      // UltimateShowAction: from `start` to `end` the camera sees only the caster and its
      // effects (UltimateShowComponent)
      kind: 'ultimateShow';
      start: number;
      end: number;
    }
  | {
      // FindTargetAction: the targets a selector finds are kept under `data.targetGroupKey`
      kind: 'findTarget';
      start: number;
      end: number;
      data: Record<string, unknown>;
    }
  | {
      // ConvertToTargetContext: the targets `data.convertFrom` names are kept under
      // `data.targetGroupKey`
      kind: 'convertTarget';
      start: number;
      end: number;
      data: Record<string, unknown>;
    }
  | {
      // MarkCanInterrupt: from `start` the skill can be interrupted (by movement, another
      // skill) even within its exclusive time (Skill.canInterrupt)
      kind: 'canInterrupt';
      start: number;
      end: number;
    }
  | {
      // JumpToAction: the timeline goes on from `dest` when every condition holds (none: always)
      kind: 'jump';
      start: number;
      end: number;
      dest: number;
      conditions: ({ type: string } & Record<string, unknown>)[];
    }
  | {
      // ChangeSkillAction: from `start` the slot casts `skill` — for `duration` seconds
      // ('specificTime'), for good ('infinite'), or until the action's window ends
      // ('finishByAction'); then it casts `revertTo` again (null: what it cast before)
      kind: 'changeSkill';
      start: number;
      end: number;
      slot: 'NormalSkill' | 'ComboSkill' | 'UltimateSkill';
      skill: string;
      lifeTime: 'specificTime' | 'infinite' | 'finishByAction';
      duration: HGRPBlackboardValue;
      revertTo: string | null;
    }
  | {
      // ReceiveMoveInputAction: from `start` to `end` the caster moves the way the player asks
      // (`data`: speedType, speed, speedCurve, faceToMoveDir, rotateSpeed, ... verbatim)
      kind: 'receiveMoveInput';
      start: number;
      end: number;
      data: Record<string, unknown>;
    }
  | {
      // EventListenerAction: from `start` to `end`, each listener's actions run when the caster
      // hears its ability event (AbilitySystem.Event value) and its conditions hold
      kind: 'listen';
      start: number;
      end: number;
      listeners: {
        event: number;
        conditions: ({ type: string } & Record<string, unknown>)[];
        actions: HGRPTimelineAction[];
      }[];
    }
  | {
      // CreateBuffAction: the buffs created on the caster
      kind: 'createBuff';
      start: number;
      end: number;
      buffs: string[];
    }
  | {
      // FinishBuffAction: the caster's buffs finished
      kind: 'finishBuff';
      start: number;
      end: number;
      buffs: string[];
    }
  | {
      // IfElseAction the cook cannot decide: `then` runs when every condition holds, `else`
      // otherwise, at once at `start`
      kind: 'branch';
      start: number;
      end: number;
      conditions: ({ type: string } & Record<string, unknown>)[];
      then: HGRPTimelineAction[];
      else: HGRPTimelineAction[];
    };

// An action taken from the succeed (or fail) actions of an IfElse that only asks whether the
// caster is the main character: decided for the character the player controls
export type HGRPTimelineAction = HGRPSkillAction & { mainCharacterBranch?: true };

// A number an action holds, or the key of the skill's blackboard entry holding it
export interface HGRPBlackboardValue {
  useBlackboardKey: boolean;
  value: number;
  blackboardKey: string;
}

// A blackboard entry (a skill's, or the entity's defaults)
export interface HGRPBlackboardEntry {
  key: string;
  valueDouble: number;
  valueStr: string;
  isDynamic: boolean | number;
}

// A mode of the character (AbilitySystemData.modeConfig.modes) verbatim: modeId, modeLayer,
// overrideNormalAttackList / normalAttackList, overrideCmdMapping / cmdMapping
// (BattleCommandType -> skill id), overrideModelKey / modelKey, applyAnimBool / animBoolName, ...
export interface HGRPMode {
  modeId: string;
  modeLayer: string;
  overrideNormalAttackList: boolean | number;
  normalAttackList: string[];
  overrideCmdMapping: boolean | number;
  cmdMapping: { _keyData: number[]; _valueData: string[] };
  // The stand and the dashes (forward, back, left, right) of the mode's own Animator states,
  // where it has them
  locomotion?: {
    stand: HGRPMontageClip;
    dashes: Partial<Record<'f' | 'b' | 'l' | 'r', HGRPMontageClip>>;
  } | null;
  [field: string]: unknown;
}

// A Unity Vector3 as the export writes it
export interface HGRPVector3 {
  x: number;
  y: number;
  z: number;
}

export interface HGRPSkill {
  // Timeline frames per second (SkillData.get_duration: durationFrame / 30)
  frameRate: number;
  durationFrame: number;
  // The time the skill takes no interruption for, in frames of the time it has played
  // (Skill.canInterrupt: the duration timer's passed time), not of the timeline's position
  exclusiveFrame: number;
  canMove: boolean;
  canCastInAir: boolean;
  characterReturnToIdle: boolean;
  dontInterruptCombo: boolean | undefined;
  blackboard: unknown;
  // Where a cast with no target aims: when `canDummyCast`, at `positionOffset` in the caster's root
  // frame
  dummy: { canDummyCast: boolean; positionOffset: HGRPVector3 };
  // The top-level timeline actions of the kinds above, those of the main character's branches
  // and the branches left to the runtime, by start frame
  actions: HGRPTimelineAction[];
  // Every other top-level action type, with its count (not carried)
  otherActions: Record<string, number>;
  // EffectActions inside branching actions other than IfElse (Switch, ...), not carried
  nestedEffects: number;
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
  transitionDuration: number;
  fixedDuration: boolean;
  autoBlendOut: boolean;
  blendOutTime: number;
  layerIndex: number;
}

// A MountPoint placed on the converted glb (hgrp-cook vfx-mounts `place`)
export interface HGRPMountSocket {
  // The glb node, by its path of names below the scene ('' = the scene's first root)
  node: string;
  // From that node's frame to the Unity node's (the frame an effect is authored in), column-major 4x4
  socket: number[];
}

export interface HGRPPlungingAttack {
  startDuration: number;
  endDuration: number;
  enableOverridePlungingAttackDownSpeed: boolean | number;
  overridePlungingAttackDownSpeed: number;
}

// The battle.json schema this reader reads; the cook writes the same number
export const HGRP_BATTLE_SCHEMA = 5;

export const HGRP_BUFF_LIMITED = 0;
export const HGRP_BUFF_INFINITY = 1;

export interface HGRPBattle {
  schemaVersion: typeof HGRP_BATTLE_SCHEMA;
  // The entity template's id (`chr_0038_purrche`): the key of per-character gameplay settings
  // (AIFollowSetting.followSetting)
  templateId: string;
  bodyType: {
    value: number;
    // BodyType enum name (`Lady`)
    name: string;
    // The `_common/<clipSet>` locomotion set
    clipSet: string;
    // BodyTypeConfigTable entry (camera offsets, `_bodyScale`)
    config: Record<string, unknown>;
  };
  // CharacterMovementComponentData: `data` = movementData (per-character multipliers), and the
  // collision proxy. The MovementSetting itself is `_global/movement.json`.
  movement: {
    data: Record<string, unknown>;
    proxyShape: { height: number; radius: number };
  } | null;
  // MountPoint enum name -> model node name ('' when the template leaves it unset)
  mountPoints: Record<string, string>;
  // The mount points on the converted glb: the model root (MountPoint.None / ModelRoot), and each
  // that names a node; null with the reason in `unplaced` where the glb lacks the node (the
  // template is the world model's). Null when the cook found no converted glb.
  mountSockets: {
    root: HGRPMountSocket;
    byMountPoint: Record<string, HGRPMountSocket | null>;
    unplaced: Record<string, string>;
  } | null;
  // The enums the effect actions' numbers are read through, by C# name: name -> value
  enums: Record<string, Record<string, number>>;
  // AbilitySystemData.skillDataBundle verbatim: normalAttackList, normalSkillId, dodgeSkillId,
  // ultimateSkillId, comboSkillId, defaultCmdMapping, ...
  bundle: Record<string, unknown>;
  modes: HGRPMode[];
  // The entity blackboard's defaults (AbilitySystemData.entityBlackboard)
  entityBlackboard: HGRPBlackboardEntry[];
  // The plunging attack's settings (the bundle names its skills); null for a template without
  plungingAttack: HGRPPlungingAttack | null;
  // The buffs that switch modes while they last, by id: the modes, the buff's lifetime
  // (Buff.LifeType: HGRP_BUFF_LIMITED or HGRP_BUFF_INFINITY) and its template's duration
  modeBuffs: Record<string, { modes: string[]; lifeType: number; duration: HGRPBlackboardValue }>;
  skills: Record<string, HGRPSkill>;
  // The montages the skills' animation actions play
  montages: Record<string, HGRPMontage>;
  // Montages named by skills of another character, which this AnimationConfig does not have
  missingMontages: string[];
  // AbilityEntityTemplateData by id: its own fields verbatim (`data`: lifeType, duration, moveType,
  // hasModel, modelKey, ...), the gameplay tags it is born with (bornTag, by id), its
  // AbilityEntityRootComponentData and its skills' ids
  abilityEntities: Record<
    string,
    {
      data: Record<string, unknown>;
      tags: number[];
      root: Record<string, unknown> | null;
      skills: string[];
    }
  >;
  // ProjectileTemplateData by id: its mount points and its ProjectileComponentData verbatim
  // (move modes, finish rules, effect lists), minus the collider shapes
  projectiles: Record<
    string,
    {
      useWeaponEmitMountPoint: boolean | number;
      emitMountPoint: number;
      weaponIndex: number;
      weaponMountPoint: number;
      hitMountPoint: number;
      data: Record<string, unknown>;
    }
  >;
  // Skill camera key (skillCameraConfig) -> its clip and the cooked track, a path in the
  // character folder; a key the export names no clip for is not here
  cameras: Record<string, { clip: string; track: string }>;
  // Effect name -> the export's resolution (`{prefab}` / `{entityVfx}`, null: no asset)
  effects: Record<string, unknown>;
}
