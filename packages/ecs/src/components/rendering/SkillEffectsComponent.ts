import type { ReadonlyMat4, ReadonlyQuat, ReadonlyVec3 } from 'gl-matrix';
import type { VfxEffect } from '@renderer/assets/vfx/types';
import { Component } from '../../core/ecs/Component';
import type { ParticleEffectResources } from '@renderer/assets/vfx/resources';

/** A frame of the host's pose: a node's posed model matrix times `local`. */
export interface SkillEffectMount {
  // Index into the host model's nodes
  node: number;
  // From the node's frame to the mount's, column-major 4x4
  local: ReadonlyMat4;
}

/**
 * A mount reference resolved at runtime by SkillEffectSystem when an effect does not sit on a
 * static node of the host's own skeleton:
 * - `camera`: the active camera's Unity-mirrored world frame (`FollowCamera`)
 * - `weapon`: a weapon entity (`weaponIndex`) and node (`WeaponMountPoint`), falling back to `fallback`
 * - `target`: a target anchor (`'target'`, `{ context }`, or `'host'` + `finderOffset`), falling back to `fallback` or a forward target point
 */
export type SkillEffectMountRef =
  | { kind: 'camera'; fallback: SkillEffectMount }
  | { kind: 'weapon'; weaponIndex: number; mountPoint: number; fallback: SkillEffectMount }
  | {
      kind: 'target';
      anchor: 'target' | { context: string } | 'host';
      finderOffset?: ReadonlyVec3;
      grounded?: boolean;
      fallback: SkillEffectMount;
    };

/**
 * Where an effect stands while it is placed, the effect's root: a point and a rotation in world
 * space, at the host's world scale times `scale`. Vectors and rotations are in the engine's frame
 * (Unity's mirrored through x).
 */
export interface SkillEffectPlacement {
  // Follows `mount` every frame, or placed on it once when spawned
  follow: boolean;
  mount: SkillEffectMount;
  // Optional runtime-resolved mount reference overriding `mount` (camera, weapon, target)
  mountRef?: SkillEffectMountRef;
  // A following effect lets go of the point / the rotation once it has run this many seconds
  // (0: never)
  unpackPointAfter: number;
  unpackRotationAfter: number;
  // From the point, in host units: in the mount's rotation when following, otherwise rotated
  // by the look along `offsetAlong` — the effect's direction, or the forward of a frame (the
  // host's facing) — reversed where asked. Without a direction to look along, the spawn
  // rotation stands in.
  offset: ReadonlyVec3;
  offsetAlong: { kind: 'direction' } | { kind: 'forward'; of: SkillEffectMount };
  offsetReversed: boolean;
  // The point is held on the host's ground
  grounded: boolean;
  // `mount`: the mount's rotation, followed. `rotationMount`: that frame's rotation, followed,
  // times `selfRotation`. `spawn`: the look along `direction` times `selfRotation`, kept.
  rotation: 'mount' | 'rotationMount' | 'spawn';
  rotationMount: SkillEffectMount;
  // Optional runtime-resolved mount reference overriding `rotationMount`
  rotationMountRef?: SkillEffectMountRef;
  // `rotationMount`: its forward; `world`: world +z; `none`: no direction (identity look);
  // `sourceToTarget` / `targetToSource`: vector between host and target; `camera`: active camera forward;
  // `target`: target forward (world +z for a point)
  direction:
    | 'rotationMount'
    | 'world'
    | 'none'
    | 'sourceToTarget'
    | 'targetToSource'
    | 'camera'
    | 'target';
  directionReversed: boolean;
  selfRotation: ReadonlyQuat;
  scale: ReadonlyVec3;
}

/**
 * What ends an effect when its EffectAction ends: it stops following the point or the rotation
 * where asked, and is removed when the action asks for it or ended within `interruptTime` seconds
 * of its start; otherwise it plays on.
 */
export interface SkillEffectRelease {
  byAction: boolean;
  interruptTime: number;
  unpackPosition: boolean;
  unpackRotation: boolean;
}

/** One effect action of a skill's timeline, in seconds of the cast. */
export type SkillEffectAction =
  | {
      kind?: 'prefab';
      // Key into SkillEffectsComponent.effects
      effect: string;
      start: number;
      end: number;
      placement: SkillEffectPlacement;
      release: SkillEffectRelease;
    }
  | {
      kind: 'entityVfx';
      // Key into EntityRenderVfxComponent.effects
      effect: string;
      start: number;
      end: number;
      release: SkillEffectRelease;
      // Optional target anchor when not applied to the host itself (skipped if no target entity exists)
      target?: 'target' | { context: string };
    };

export interface LoadedSkillEffect {
  effect: VfxEffect;
  resources: ParticleEffectResources;
}

/** An effect SkillEffectSystem spawned. */
export interface SpawnedSkillEffect {
  entity: string;
  action: SkillEffectAction;
  // Its action has ended (OnEnd ran)
  ended: boolean;
  // Still follows its mount (the point, and the rotation when it takes the mount's), and its
  // rotation mount
  followsMount: boolean;
  followsRotationMount: boolean;
  // True for entityVfx actions (no particle entity, driven on host's EntityRenderVfxComponent)
  isEntityVfx?: boolean;
  // Timeline owner key on EntityRenderVfxComponent.timeline (for entityVfxAction or EffectSetting.entityVfx)
  vfxOwner?: string;
}

export interface SkillEffectsProps {
  // By skill id, the effect actions of its timeline the host can play
  bySkill: ReadonlyMap<string, readonly SkillEffectAction[]>;
}

/**
 * The effects a host's skills bring (SkillEffectSystem spawns them as the cast its
 * SkillCastComponent reports plays), and those it has spawned.
 */
export class SkillEffectsComponent extends Component {
  static componentName = 'SkillEffects';

  bySkill: ReadonlyMap<string, readonly SkillEffectAction[]> = new Map();
  // Loaded by name; an action whose effect is not here when it starts is skipped
  effects = new Map<string, LoadedSkillEffect>();
  // Weapon entities keyed by Battle weaponIndex (0/1 = equipped weapon copies, 10+ = world weapons)
  weapons = new Map<number, string>();
  // Optional target entity ID for Target/Context/InstantSearch placement
  targetEntity: string | undefined = undefined;
  // Optional world-space target point override when no targetEntity or SkillSpawns target is set
  targetPoint: ReadonlyVec3 | undefined = undefined;
  // The cast last seen (SkillCastComponent.cast), its skill and the time it had reached
  cast = 0;
  skill: string | undefined = undefined;
  elapsed = 0;
  // Indices into the cast skill's actions that have started
  started = new Set<number>();
  spawned: SpawnedSkillEffect[] = [];
  nextVfxOwner = 0;
  lastVfxClock: number | undefined = undefined;

  constructor(props: SkillEffectsProps) {
    super(SkillEffectsComponent.componentName);
    this.bySkill = props.bySkill;
  }

  recreate(props: SkillEffectsProps): void {
    this.reset();
    this.bySkill = props.bySkill;
  }

  reset(): void {
    super.reset();
    this.bySkill = new Map();
    this.effects = new Map();
    this.weapons = new Map();
    this.targetEntity = undefined;
    this.targetPoint = undefined;
    this.cast = 0;
    this.skill = undefined;
    this.elapsed = 0;
    this.started = new Set();
    this.spawned = [];
    this.nextVfxOwner = 0;
    this.lastVfxClock = undefined;
  }
}
