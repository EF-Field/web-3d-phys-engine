import { restWorldMatrices, type AnimatedModel } from '@animation/rig';
import type { ShardPattern } from '@renderer/geometry/shards/types';
import { mat4 } from 'gl-matrix';
import { Component } from '../../core/ecs/Component';

/** A model's shards, and what takes one from the rest pose into its node's own frame. */
export interface BreakPattern {
  shards: ShardPattern;
  // 16 per node of the model: the inverse of its rest matrix; none for a model without nodes
  fromRest: Float32Array;
  // A sphere about the shards at rest, model units
  center: readonly [number, number, number];
  radius: number;
}

/** The pattern of `shards`, cut from `model` at rest, or from a mesh that is no model. */
export function breakPattern(model: AnimatedModel | undefined, shards: ShardPattern): BreakPattern {
  const fromRest = model ? restWorldMatrices(model) : new Float32Array(0);
  for (let at = 0; at < fromRest.length; at += 16) {
    const matrix = fromRest.subarray(at, at + 16);
    // A node scaled to nothing carries no shard anywhere
    if (!mat4.invert(matrix, matrix)) matrix.fill(0);
  }
  const { centers, halfExtents, count } = shards;
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 3 * count; i++) {
    low[i % 3] = Math.min(low[i % 3], centers[i]);
    high[i % 3] = Math.max(high[i % 3], centers[i]);
  }
  const center = [0, 1, 2].map((k) => (low[k] + high[k]) / 2) as [number, number, number];
  let radius = 0;
  for (let at = 0; at < 3 * count; at += 3) {
    const out = Math.hypot(
      centers[at] - center[0],
      centers[at + 1] - center[1],
      centers[at + 2] - center[2],
    );
    const own = Math.hypot(halfExtents[at], halfExtents[at + 1], halfExtents[at + 2]);
    radius = Math.max(radius, out + own);
  }
  return { shards, fromRest, center, radius };
}

export interface BreakableProps {
  pattern: BreakPattern;
  // kg
  mass: number;
  // N·s: the hardest blow it holds together under
  threshold: number;
  // 0 to 1: how much of the energy a blow has past that throws the shards apart; the rest goes into
  // the break itself
  scatter: number;
  // J/kg: what is let go in it when it breaks, whatever the blow, and throws its shards apart
  energy: number;
  // kg/m³: what its shards are to the air once they are loose. Light ones shoot out and are
  // stopped within a few of their lengths, heavy ones fly on and fall
  density: number;
  // Seconds its shards stay
  lifetime: number;
}

/**
 * A body that breaks into shards under a blow past its threshold (ShatterSystem): the shards fill
 * the outline it has in the pose it is struck in, and take its place.
 */
export class BreakableComponent extends Component {
  static componentName = 'Breakable';

  pattern!: BreakPattern;
  mass = 0;
  threshold = 0;
  scatter = 0;
  energy = 0;
  density = 0;
  lifetime = 0;
  // The serial of the last of the scene's actions (WorldActionsComponent) it was tried against
  taken: number | undefined = undefined;
  // N·s: the hardest blow of the last frame it was tried in, held together under; 0 without one
  withstood = 0;

  constructor(props: BreakableProps) {
    super(BreakableComponent.componentName);
    this.assign(props);
  }

  recreate(props: BreakableProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.taken = undefined;
    this.withstood = 0;
  }

  private assign(props: BreakableProps): void {
    const { pattern, mass, threshold, scatter, energy, density, lifetime } = props;
    this.pattern = pattern;
    this.mass = mass;
    this.threshold = threshold;
    this.scatter = scatter;
    this.energy = energy;
    this.density = density;
    this.lifetime = lifetime;
  }
}
