import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';

/** Where a force on the medium acts, world units: a ball, or an upright cylinder on `base`. */
export type WorldForceShape =
  | { kind: 'sphere'; center: Vec3; radius: number }
  | { kind: 'column'; base: Vec3; radius: number; height: number };

/**
 * A force on the medium (the air) no law of it gives — magic — held for as long as it is listed,
 * lengths in world units, the rest in SI:
 * - `accelerate`: everything of the medium within the shape gains `acceleration` m/s²;
 * - `attract`: the medium of a layer `height` thick standing on `center`, within `radius` of its
 *   axis, is drawn in toward the axis at `speed` m/s and sent far away as it converges there;
 * - `damp`: the medium's motion within the shape dies away at `rate` per second.
 */
export type WorldMediumForce =
  | { kind: 'accelerate'; shape: WorldForceShape; acceleration: Vec3 }
  | { kind: 'attract'; center: Vec3; radius: number; height: number; speed: number }
  | { kind: 'damp'; shape: WorldForceShape; rate: number };

/** The medium within a column gains `velocity` m/s at once. */
export interface WorldKick {
  shape: Extract<WorldForceShape, { kind: 'column' }>;
  velocity: Vec3;
}

/**
 * The forces on the medium this frame, on the scene's entity (one per world): `active` is
 * written anew every frame with what acts now, `kicks` gathers the one-off kicks until whatever
 * carries the medium (the reaction air) takes them. `unit` is the world units a metre takes.
 */
export class MediumForcesComponent extends Component {
  static componentName = 'MediumForces';

  unit = 1;
  active: WorldMediumForce[] = [];
  kicks: WorldKick[] = [];

  constructor() {
    super(MediumForcesComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.unit = 1;
    this.active = [];
    this.kicks = [];
  }
}
