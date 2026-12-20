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
 * A frame an effect is placed on: a mount of the host's pose, a mount point of a weapon the host
 * carries (SkillWeaponComponent `index`; the host's root when it carries none), or the active
 * camera's view (+Z forward, +Y up).
 */
export type SkillEffectFrame = SkillEffectMount | { weapon: number; point: string } | 'camera';

/**
 * Where an effect stands while it is placed, the effect's root: a point and a rotation in world
 * space, at the host's world scale times `scale`. Vectors and rotations are in the engine's frame
 * (Unity's mirrored through x).
 */
export interface SkillEffectPlacement {
  // Follows `mount` every frame, or placed on it once when spawned
  follow: boolean;
  mount: SkillEffectFrame;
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
  rotationMount: SkillEffectFrame;
  // `rotationMount`: its forward; `world`: world +z; `none`: no direction (identity look)
  direction: 'rotationMount' | 'world' | 'none';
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
export interface SkillEffectAction {
  // Key into SkillEffectsComponent.effects
  effect: string;
  start: number;
  end: number;
  placement: SkillEffectPlacement;
  release: SkillEffectRelease;
  // Whose renderers wear the effect's entity render VFX: the host's own, or those of the weapon
  // it carries (a weapon effect)
  wornBy: 'host' | 'weapon';
}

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
  // The cast last seen (SkillCastComponent.cast), its skill and the time it had reached
  cast = 0;
  skill: string | undefined = undefined;
  elapsed = 0;
  // Indices into the cast skill's actions that have started
  started = new Set<number>();
  spawned: SpawnedSkillEffect[] = [];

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
    this.cast = 0;
    this.skill = undefined;
    this.elapsed = 0;
    this.started = new Set();
    this.spawned = [];
  }
}
