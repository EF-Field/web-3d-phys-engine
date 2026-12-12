import { Component } from '../../core/ecs/Component';
import type { MoveTier } from '../combat/CastEffectsComponent';

/**
 * The coefficients of the simple level of physics (PhysicsLevel `simple`): what a move does to a
 * loose prop, set to look right rather than worked out. A sweep of each tier carries what its
 * blade hits on at `transfer` of the blade's speed and throws it up at `lift` m/s; a body walking
 * into a heap shoves what it touches `aside` and `up`, m/s. The simulated level takes none of
 * these: there the moves' masses and speeds decide.
 */
export interface SimplePhysicsConfig {
  sweep: Record<MoveTier, { transfer: number; lift: number }>;
  shove: { aside: number; up: number };
}

/**
 * The engine's own simple physics: a blade carries what it hits on at its speed and throws
 * nothing up; a body walking into a heap knocks what it touches aside and up a little.
 */
export const SIMPLE_PHYSICS: SimplePhysicsConfig = {
  sweep: {
    attack: { transfer: 1, lift: 0 },
    skill: { transfer: 1, lift: 0 },
    ultimate: { transfer: 1, lift: 0 },
  },
  shove: { aside: 1.5, up: 0.8 },
};

/** A scene's simple physics (SimplePhysicsConfig), over the engine's own (SIMPLE_PHYSICS). */
export class SimplePhysicsComponent extends Component {
  static componentName = 'SimplePhysics';

  config: SimplePhysicsConfig = SIMPLE_PHYSICS;

  constructor(config: SimplePhysicsConfig) {
    super(SimplePhysicsComponent.componentName);
    this.config = structuredClone(config);
  }

  recreate(config: SimplePhysicsConfig): void {
    this.reset();
    this.config = structuredClone(config);
  }

  reset(): void {
    super.reset();
    this.config = SIMPLE_PHYSICS;
  }
}
