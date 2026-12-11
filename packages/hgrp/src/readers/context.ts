// What every battle reader shares: how it says what it leaves out, where a host's mount points
// stand, and how a skill's numbers and frames read.
//
// A reader translates the cooked battle data (formats/battle.ts) into one system's terms once,
// at load. What the system cannot stand for is never guessed: the reader returns a `Skip`
// (the reason, in words) in place of the result, and its caller counts it in `Skips`.

import { mat4 } from 'gl-matrix';
import type {
  SkillEffectFrame,
  SkillEffectMount,
} from '@ecs/components/rendering/SkillEffectsComponent';
import type { Curve } from '@animation/curve';
import { nodePaths } from '@animation/rig';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { curveFromKeys } from '../formats/curve';
import type {
  HGRPBattle,
  HGRPCurve,
  HGRPMountRef,
  HGRPMountSocket,
  HGRPSkill,
  HGRPTarget,
  HGRPValue,
} from '../formats/battle';

/** Why a reader left something out. */
export type Skip = string;

export const isSkip = (read: unknown): read is Skip => typeof read === 'string';

/** Counts what a reader leaves out, by reason. */
export class Skips {
  readonly counts = new Map<string, number>();

  add(reason: Skip): undefined {
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1);
    return undefined;
  }
}

/** Where a host's MountPoints stand, by name, and its root (MountPoint None / ModelRoot). */
export interface HGRPMounts {
  root: SkillEffectMount;
  // The mount, or why the host has none there
  mount(name: string): SkillEffectMount | Skip;
}

const isRoot = (name: string) => name === 'None' || name === 'ModelRoot';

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
      if (isRoot(name)) return root;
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
    if (isRoot(name)) return ROOT_MOUNTS.root;
    return `mount point ${name} on a spawned entity's model (not exported)`;
  },
};

/** A mount reference on a host: one of its MountPoints, or a point of a weapon it carries. */
export function frameOf(mounts: HGRPMounts, ref: HGRPMountRef): SkillEffectFrame | Skip {
  return 'weapon' in ref ? { weapon: ref.weapon, point: ref.point } : mounts.mount(ref.point);
}

/** A target's name in a reason. */
export function targetName(target: HGRPTarget): string {
  return target.kind === 'other' ? target.name : target.kind;
}

/** A skill's numbers: its own, or its blackboard's that the skill data sets. */
export class SkillValues {
  constructor(readonly skill: HGRPSkill) {}

  /** The value, or undefined for one set at run time (or a key the skill has not). */
  of(value: HGRPValue): number | undefined {
    if (typeof value === 'number') return value;
    return this.entry(value.key);
  }

  /** The blackboard entry `key`, as the skill data sets it; undefined for a dynamic one. */
  entry(key: string): number | undefined {
    const entry = this.skill.blackboard[key];
    return entry && !entry.dynamic ? entry.value : undefined;
  }

  /** A frame of the skill's timeline in seconds. */
  seconds(frame: number): number {
    return frame / this.skill.frameRate;
  }
}

/** The blackboard key a value names, if it names one. */
export const keyOf = (value: HGRPValue): string | undefined =>
  typeof value === 'number' ? undefined : value.key;

/** The curve, or why it cannot be evaluated. */
export function curveOf(curve: HGRPCurve, name: string): Curve | Skip {
  if (curve.weighted) return `${name}: weighted curve keys are not supported`;
  try {
    return curveFromKeys(curve, name);
  } catch (error) {
    return (error as Error).message;
  }
}
