import { mat4 } from 'gl-matrix';
import { unityRotation, unityVector } from '../frames';
import type {
  SkillEffectAction,
  SkillEffectMount,
  SkillEffectMountRef,
  SkillEffectPlacement,
} from '@ecs/components/rendering/SkillEffectsComponent';
import { nodePaths } from '@animation/rig';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type {
  HGRPBattle,
  HGRPMountSocket,
  HGRPSkill,
  HGRPSkillAction,
  HGRPTimelineAction,
} from '../formats/battle';

// Effect actions (EffectAction, and the EffectActionCfg lists of a projectile) read into
// SkillEffectSystem's terms, on the host that plays them: a character, its MountPoints on its
// glb, equipped/world weapon nodes, the active camera, target points/entities, or an entity its
// skills spawned, standing on its root.
//
// Only actions depending on runtime blackboard numbers or viewport anchoring are left out and
// counted.

// An effect's unpack delays count frames of 1/30 s
const EFFECT_FRAME_RATE = 30;

// battle.json's effect action configuration (EffectActionCfg), the fields read here
export interface EffectActionCfg {
  effectName: string;
  fxType: number;
  moveType: number;
  mountPoint: number;
  useWeaponMountPoint: boolean;
  weaponIndex?: number;
  weaponMountPoint?: number;
  rotType: number;
  rotMountPoint: number;
  rotUseWeaponMountPoint: boolean;
  rotWeaponIndex?: number;
  rotWeaponMountPoint?: number;
  directionRef: number;
  revertDir: boolean;
  useTargetRotation: boolean;
  positionOffset: { x: number; y: number; z: number };
  usePositionOffsetBB: boolean;
  offsetDir: number;
  offsetDirRevert: boolean;
  selfRotation: { x: number; y: number; z: number };
  useSelfRotationBB: boolean;
  scale: { x: number; y: number; z: number };
  useScaleBB: boolean;
  grounded: boolean;
  followGrounded: boolean;
  useCameraViewportAnchor: boolean;
  releaseByAction: boolean;
  interruptTime: number;
  unpackFollowTargetOnRelease: boolean;
  unpackFollowTargetRotOnRelease: boolean;
  unpackPosDelayFrame: number;
  unpackRotDelayFrame: number;
}

export interface EffectActionTargetSettings {
  targetSource: number;
  targetGroupKey?: string;
  centerType?: number;
  centerContextKey?: string;
  centerToGround?: boolean;
  selectorData?: {
    finderData?: {
      $type?: string;
      positionOffset?: { x: number; y: number; z: number };
    };
  };
}

export interface EffectActionData extends Record<string, unknown> {
  targetSettings: EffectActionTargetSettings;
  effectSource: { targetSource: number };
  effectActionCfg: EffectActionCfg;
}

/** Where a host's MountPoints stand, by enum name, and its root (MountPoint.None / ModelRoot). */
export interface HGRPMounts {
  root: SkillEffectMount;
  // The mount, or why the host has none there
  mount(name: string): SkillEffectMount | string;
}

/** The MountPoints of a character on its converted glb (battle.json `mountSockets`). */
export function characterMounts(battle: HGRPBattle, model: GLTFModel): HGRPMounts | undefined {
  const sockets = battle.mountSockets;
  if (!sockets || !model.nodes || !model.roots) return undefined;
  const nodes = nodePaths(model.nodes, model.roots);
  const rootNode = model.roots[0];
  const mountOf = (socket: HGRPMountSocket): SkillEffectMount | undefined => {
    const node = socket.node === '' ? rootNode : nodes.get(socket.node);
    return node === undefined ? undefined : { node, local: Float32Array.from(socket.socket) };
  };
  const root = mountOf(sockets.root);
  if (!root) return undefined;
  return {
    root,
    mount(name) {
      if (name === 'None' || name === 'ModelRoot') return root;
      const socket = sockets.byMountPoint[name];
      if (socket === undefined) return `mount point ${name} not in the template`;
      if (socket === null) return `mount point ${name} not in the glb`;
      return mountOf(socket) ?? `mount point ${name}: node ${socket.node} not in the model`;
    },
  };
}

/**
 * The MountPoints of an entity a skill spawned: its root alone (an ability entity's model and
 * its mount points are not in the export).
 */
export const ROOT_MOUNTS: HGRPMounts = {
  root: { node: 0, local: mat4.create() },
  mount(name) {
    if (name === 'None' || name === 'ModelRoot') return ROOT_MOUNTS.root;
    return `mount point ${name} on a spawned entity's model (not exported)`;
  },
};

/** battle.json's enums (`HGRPBattle.enums`), by C# name. */
export class HGRPEnums {
  constructor(private readonly battle: HGRPBattle) {}

  value(enumName: string, name: string): number {
    const value = this.battle.enums[enumName]?.[name];
    if (value === undefined) throw new Error(`[hgrp] battle.json enum ${enumName} has no ${name}`);
    return value;
  }

  nameOf(enumName: string, value: number): string {
    const values = this.battle.enums[enumName] ?? {};
    return Object.keys(values).find((name) => values[name] === value) ?? String(value);
  }
}

/** Counts what a reader leaves out, by reason. */
export class Skips {
  readonly counts = new Map<string, number>();

  add(reason: string): undefined {
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1);
    return undefined;
  }
}

// The TargetSources that name the host itself: for a character every one the viewer can stand
// for; for an entity a skill spawned, its owner alone (its source is the character)
export const SELF_SOURCES = {
  character: ['Source', 'Owner', 'MainCharacter'],
  spawned: ['Owner'],
} as const;

const ACCEPTED_EFFECT_SOURCES = new Set(['Source', 'Owner', 'MainCharacter', 'Target', 'Context']);

type ResolvedEffect =
  | { kind: 'prefab'; placement: SkillEffectPlacement }
  | { kind: 'entityVfx'; effect: string; target?: 'target' | { context: string } };

/** Reads effect actions into SkillEffectSystem's terms, counting what it leaves out by reason. */
export class EffectActionReader {
  private readonly enums: HGRPEnums;

  constructor(
    private readonly battle: HGRPBattle,
    private readonly mounts: HGRPMounts,
    private readonly selfSources: readonly string[],
    readonly skips = new Skips(),
  ) {
    this.enums = new HGRPEnums(battle);
  }

  /** An EffectAction of a skill's timeline. */
  read(
    action: Extract<HGRPSkillAction, { kind: 'effect' }>,
    frameRate: number,
  ): SkillEffectAction | undefined {
    const data = action.data as EffectActionData;
    const targetName = this.nameOf('TargetSource', data.targetSettings.targetSource);
    const sourceName = this.nameOf('TargetSource', data.effectSource.targetSource);
    if (!ACCEPTED_EFFECT_SOURCES.has(sourceName)) {
      return this.skips.add(`effect source ${sourceName}`);
    }
    const targetRef = this.resolveTargetRef(targetName, data.targetSettings);
    if (typeof targetRef === 'string') return this.skips.add(targetRef);
    if (!action.effect) return this.skips.add('no effect name');
    return this.readCfg(
      action.effect,
      data.effectActionCfg,
      action.start / frameRate,
      action.end / frameRate,
      targetRef,
    );
  }

  /** An effect configuration played from `start` to `end` seconds of the host's cast. */
  readCfg(
    effect: string,
    cfg: EffectActionCfg,
    start: number,
    end: number,
    targetRef?: Extract<SkillEffectMountRef, { kind: 'target' }>,
  ): SkillEffectAction | undefined {
    const result = this.resolve(effect, cfg, targetRef);
    if (typeof result === 'string') return this.skips.add(result);
    const release = {
      byAction: cfg.releaseByAction,
      interruptTime: cfg.interruptTime,
      unpackPosition: cfg.unpackFollowTargetOnRelease,
      unpackRotation: cfg.unpackFollowTargetRotOnRelease,
    };
    if (result.kind === 'entityVfx') {
      return {
        kind: 'entityVfx',
        effect: result.effect,
        start,
        end,
        release,
        ...(result.target ? { target: result.target } : {}),
      };
    }
    return {
      effect,
      start,
      end,
      placement: result.placement,
      release,
    };
  }

  private resolveTargetRef(
    targetName: string,
    settings: EffectActionTargetSettings,
  ): Extract<SkillEffectMountRef, { kind: 'target' }> | string | undefined {
    if (this.selfSources.includes(targetName)) return undefined;
    const fallback = this.rootMount();
    if (targetName === 'Target' || targetName === 'MainTarget') {
      return { kind: 'target', anchor: 'target', fallback };
    }
    if (targetName === 'Context') {
      return { kind: 'target', anchor: { context: settings.targetGroupKey ?? '' }, fallback };
    }
    if (targetName === 'InstantSearch') {
      const center = this.nameOf('ActionTargetType', settings.centerType ?? 0);
      let anchor: 'target' | { context: string } | 'host';
      if (center === 'InputTarget') anchor = 'target';
      else if (center === 'ContextTarget') anchor = { context: settings.centerContextKey ?? '' };
      else if (center === 'ActionSource' || center === 'MainCharacter' || center === 'ActionOwner') {
        anchor = 'host';
      } else {
        return `targets InstantSearch around ${center}`;
      }
      const finder = settings.selectorData?.finderData;
      const rawOffset =
        finder?.$type?.includes('FixedPointFinder') && finder.positionOffset
          ? unityVector(finder.positionOffset)
          : undefined;
      const finderOffset =
        rawOffset && (rawOffset[0] !== 0 || rawOffset[1] !== 0 || rawOffset[2] !== 0)
          ? rawOffset
          : undefined;
      return {
        kind: 'target',
        anchor,
        ...(finderOffset ? { finderOffset } : {}),
        ...(settings.centerToGround ? { grounded: true } : {}),
        fallback,
      };
    }
    return `targets ${targetName}, not the host`;
  }

  private value(enumName: string, name: string): number {
    return this.enums.value(enumName, name);
  }

  private nameOf(enumName: string, value: number): string {
    return this.enums.nameOf(enumName, value);
  }

  // The placement (or entity VFX descriptor), or why the effect is left out
  private resolve(
    effect: string,
    cfg: EffectActionCfg,
    targetRef?: Extract<SkillEffectMountRef, { kind: 'target' }>,
  ): ResolvedEffect | string {
    const asset = this.battle.effects[effect] as
      | { prefab?: string; entityVfx?: string }
      | null
      | undefined;
    if (!asset) return 'no effect asset';

    const fxType = this.nameOf('BattleEffectType', cfg.fxType);
    const weapon = fxType === 'WeaponVfx';
    if (!asset.prefab && asset.entityVfx) {
      if (!weapon && fxType !== 'Normal') return `effect type ${fxType}`;
      const target = targetRef && targetRef.anchor !== 'host' ? targetRef.anchor : undefined;
      return { kind: 'entityVfx', effect: asset.entityVfx, target };
    }
    if (!asset.prefab) return 'no effect prefab (no asset)';
    if (cfg.usePositionOffsetBB || cfg.useSelfRotationBB || cfg.useScaleBB) {
      return 'a value from a blackboard';
    }
    if (cfg.useCameraViewportAnchor) return 'anchored to the camera viewport';

    const moveType = this.nameOf('EffectMoveType', cfg.moveType);
    // A weapon effect (BattleEffectType.WeaponVfx) follows its mount whatever its move type,
    // looking along world +z
    if (!weapon && fxType !== 'Normal') return `effect type ${fxType}`;
    if (
      !weapon &&
      !['Stationary', 'FollowTarget', 'FollowSource', 'FollowCamera', 'FollowSlot'].includes(
        moveType,
      )
    ) {
      return `move type ${moveType}`;
    }

    const isCamera = !weapon && moveType === 'FollowCamera';
    const isSlot = !weapon && moveType === 'FollowSlot';
    const follow = weapon || moveType !== 'Stationary';

    let mount: SkillEffectMount;
    let mountRef: SkillEffectMountRef | undefined;
    if (isCamera) {
      mount = this.rootMount();
      mountRef = { kind: 'camera', fallback: mount };
    } else if (isSlot) {
      // FollowSlot follows the active character slot (host in solo preview)
      const resolved = this.mount(cfg.mountPoint);
      if (typeof resolved === 'string') return resolved;
      mount = resolved;
    } else if (cfg.useWeaponMountPoint) {
      mount = this.rootMount();
      mountRef = {
        kind: 'weapon',
        weaponIndex: cfg.weaponIndex ?? 0,
        mountPoint: cfg.weaponMountPoint ?? 0,
        fallback: mount,
      };
    } else if (targetRef) {
      mount = this.rootMount();
      mountRef = targetRef;
    } else {
      const resolved = this.mount(cfg.mountPoint);
      if (typeof resolved === 'string') return resolved;
      mount = resolved;
    }

    const offset: [number, number, number] = [
      -cfg.positionOffset.x,
      cfg.positionOffset.y,
      cfg.positionOffset.z,
    ];
    const hasOffset = offset.some((v) => v !== 0);
    const offsetDir = this.nameOf('OffsetDir', cfg.offsetDir);
    let offsetAlong: SkillEffectPlacement['offsetAlong'] = { kind: 'direction' };
    if (!follow && hasOffset && offsetDir !== 'Self') {
      if (offsetDir !== 'Source' && offsetDir !== 'Target') return `offset along ${offsetDir}`;
      offsetAlong = { kind: 'forward', of: this.rootMount() };
    }

    let rotation: SkillEffectPlacement['rotation'];
    let rotationMount: SkillEffectMount = mount;
    let rotationMountRef: SkillEffectMountRef | undefined = mountRef;
    let direction: SkillEffectPlacement['direction'] | undefined;

    if (isCamera) {
      // Camera-mounted effects follow the active camera's frame plus selfRotation
      rotation = 'rotationMount';
      direction = 'camera';
    } else {
      const rotFollows = cfg.rotType === this.value('EffectRotType', 'FollowTarget');
      rotation =
        follow && cfg.useTargetRotation ? 'mount' : rotFollows ? 'rotationMount' : 'spawn';
      const directionRef = this.nameOf('EffectDirectionType', cfg.directionRef);
      if (weapon || cfg.rotType !== this.value('EffectRotType', 'Stationary')) direction = 'world';
      else if (directionRef === 'Target') direction = targetRef ? 'target' : 'rotationMount';
      else if (directionRef === 'Source') direction = 'rotationMount';
      else if (directionRef === 'SourceToTarget') direction = targetRef ? 'sourceToTarget' : 'none';
      else if (directionRef === 'TargetToSource') direction = targetRef ? 'targetToSource' : 'none';
      else if (directionRef === 'CameraForward') direction = 'camera';

      const needsDirection =
        rotation === 'spawn' || (!follow && hasOffset && offsetAlong.kind === 'direction');
      if (needsDirection && !direction) return `direction ${directionRef}`;

      if (rotation === 'rotationMount' || direction === 'rotationMount') {
        if (cfg.rotUseWeaponMountPoint) {
          rotationMount = this.rootMount();
          rotationMountRef = {
            kind: 'weapon',
            weaponIndex: cfg.rotWeaponIndex ?? 0,
            mountPoint: cfg.rotWeaponMountPoint ?? 0,
            fallback: rotationMount,
          };
        } else if (targetRef && directionRef === 'Source') {
          const resolved = this.mount(cfg.rotMountPoint);
          if (typeof resolved === 'string') return `rotation ${resolved}`;
          rotationMount = resolved;
          rotationMountRef = undefined;
        } else if (targetRef) {
          rotationMount = mount;
          rotationMountRef = targetRef;
        } else {
          const resolved = this.mount(cfg.rotMountPoint);
          if (typeof resolved === 'string') return `rotation ${resolved}`;
          rotationMount = resolved;
          rotationMountRef = undefined;
        }
      }
    }

    return {
      kind: 'prefab',
      placement: {
        follow,
        mount,
        ...(mountRef ? { mountRef } : {}),
        unpackPointAfter: follow ? cfg.unpackPosDelayFrame / EFFECT_FRAME_RATE : 0,
        unpackRotationAfter: follow ? cfg.unpackRotDelayFrame / EFFECT_FRAME_RATE : 0,
        offset,
        offsetAlong,
        offsetReversed: cfg.offsetDirRevert,
        grounded: follow ? cfg.followGrounded : cfg.grounded,
        rotation,
        rotationMount,
        ...(rotationMountRef ? { rotationMountRef } : {}),
        direction: direction ?? 'none',
        directionReversed: cfg.revertDir,
        selfRotation: unityRotation(cfg.selfRotation),
        scale: [cfg.scale.x, cfg.scale.y, cfg.scale.z],
      },
    };
  }

  private rootMount(): SkillEffectMount {
    return this.mounts.root;
  }

  // A MountPoint of the host, by value
  private mount(value: number): SkillEffectMount | string {
    return this.mounts.mount(this.nameOf('MountPoint', value));
  }
}

interface BranchBlackboardValue {
  useBlackboardKey: boolean | number;
  value: number;
  blackboardKey?: string;
}

interface BranchBlackboardEntry {
  key: string;
  valueDouble: number;
  isDynamic: boolean | number;
}

function evalBranchCondition(
  enums: HGRPEnums,
  blackboard: readonly BranchBlackboardEntry[],
  condition: { type: string } & Record<string, unknown>,
  host: 'character' | 'spawned',
): boolean | undefined {
  if (condition.type === 'CheckMainCharacterCondition+Data') {
    const source = (condition.checkTarget as { targetSource?: number } | undefined)?.targetSource;
    if (source === undefined) return undefined;
    const name = enums.nameOf('TargetSource', source);
    if (name === 'Source' || name === 'MainCharacter') return true;
    if (name === 'Owner') return host === 'character';
    return undefined;
  }
  if (condition.type === 'CompareFloat+Data') {
    const data = condition as unknown as {
      valueA: BranchBlackboardValue;
      valueB: BranchBlackboardValue;
      compare: number;
    };
    const readVal = (v: BranchBlackboardValue): number | undefined => {
      if (!v.useBlackboardKey) return v.value;
      const entry = blackboard.find((e) => e.key === v.blackboardKey);
      return entry && !entry.isDynamic ? entry.valueDouble : undefined;
    };
    const a = readVal(data.valueA);
    const b = readVal(data.valueB);
    if (a === undefined || b === undefined) return undefined;
    switch (enums.nameOf('CompareType', data.compare)) {
      case 'LT':
        return a < b;
      case 'LE':
        return a <= b;
      case 'GT':
        return a > b;
      case 'GE':
        return a >= b;
      case 'Equals':
        return a === b;
      default:
        return undefined;
    }
  }
  return undefined;
}

/**
 * Reads all EffectActions on `skill` (including those nested inside `branch` / IfElseAction
 * nodes) in timeline order. Static branch conditions (`CheckMainCharacterCondition`, non-dynamic
 * `CompareFloat`) pick their decided side; runtime-decided branches take the primary `then` branch
 * (falling back to `else` when `then` is empty) so mutually exclusive variants do not overlap.
 */
export function readSkillEffects(
  battle: HGRPBattle,
  skill: HGRPSkill,
  reader: EffectActionReader,
  host: 'character' | 'spawned',
): SkillEffectAction[] {
  const enums = new HGRPEnums(battle);
  const blackboard = Array.isArray(skill.blackboard)
    ? (skill.blackboard as BranchBlackboardEntry[])
    : [];
  const out: SkillEffectAction[] = [];

  const visit = (actions: readonly HGRPTimelineAction[]) => {
    for (const action of actions) {
      if (action.kind === 'effect') {
        const read = reader.read(action, skill.frameRate);
        if (read) out.push(read);
      } else if (action.kind === 'branch') {
        let decided: boolean | undefined = true;
        for (const cond of action.conditions) {
          const r = evalBranchCondition(enums, blackboard, cond, host);
          if (r === false) {
            decided = false;
            break;
          }
          if (r === undefined) decided = undefined;
        }
        if (decided === true) visit(action.then);
        else if (decided === false) visit(action.else);
        else visit(action.then.length > 0 ? action.then : action.else);
      }
    }
  };

  visit(skill.actions);
  return out;
}
