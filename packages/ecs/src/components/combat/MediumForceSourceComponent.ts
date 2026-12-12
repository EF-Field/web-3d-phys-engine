import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';
import type { StrikeCenter } from './PropStrikesComponent';

/**
 * A force a cast puts on the medium around where it centers (metres, m/s, m/s², 1/s;
 * MediumForcesComponent says what each does):
 * - `attract`: while it lasts, an attractor drawing in a layer `height` thick standing `above`
 *   metres over the center;
 * - `accelerate` / `damp`: while it lasts, on a column `radius` wide and `height` high standing
 *   `above` metres over the center;
 * - `kick`: once, the column's medium gains `velocity`.
 */
export type MediumForceEffect =
  | {
      kind: 'attract';
      center: StrikeCenter;
      radius: number;
      height: number;
      speed: number;
      above: number;
    }
  | {
      kind: 'accelerate';
      center: StrikeCenter;
      radius: number;
      height: number;
      above: number;
      acceleration: Vec3;
    }
  | {
      kind: 'damp';
      center: StrikeCenter;
      radius: number;
      height: number;
      above: number;
      rate: number;
    }
  | {
      kind: 'kick';
      center: StrikeCenter;
      radius: number;
      height: number;
      above: number;
      velocity: Vec3;
    };

/** A force of a cast going on, and whether a kick has been dealt. */
export interface MediumForceMove {
  effect: MediumForceEffect;
  dealt: boolean;
}

/**
 * The forces on the medium a character's casts hold now: a combat hook opens each as a state of
 * the cast (CombatAction `force`) and its end takes it away; MediumForceSystem places them.
 */
export class MediumForceSourceComponent extends Component {
  static componentName = 'MediumForceSource';

  active: MediumForceMove[] = [];

  constructor() {
    super(MediumForceSourceComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.active = [];
  }
}
