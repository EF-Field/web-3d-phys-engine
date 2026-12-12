import type { HumanBone } from '@animation/humanoid/humanoid';
import { Component } from '../../core/ecs/Component';
import type { Vec3 } from '../../types/types';

/**
 * A point of an entity that stirs the air as it moves: on a humanoid bone or a node of the
 * entity's own pose, or fixed in the entity's own frame (a blade's tip on a weapon). `local` is
 * in the bone's, the node's or the entity's frame, model units; `radius` is how far the stirred
 * air reaches, metres.
 */
export interface WakePoint {
  bone?: HumanBone;
  node?: number;
  local: Vec3;
  radius: number;
}

export interface WakeEmitterProps {
  points: WakePoint[];
  // The entity whose sweeps (CastEffectsComponent) alone set the points stirring: a
  // weapon carried along moves no more air than the hand that holds it; swung, it does
  striker?: string;
}

/**
 * The points of an entity whose motion drags the air around them along (PropActionSystem):
 * feet and hips walking, a blade swinging. Each frame a point's air moves at the point's own
 * velocity, fading out to its radius, and turbulent in proportion.
 */
export class WakeEmitterComponent extends Component {
  static componentName = 'WakeEmitter';

  points: WakePoint[] = [];
  striker: string | undefined = undefined;
  // World positions of the points last frame (3 a point), and whether they hold one
  previous = new Float32Array(0);
  primed = false;
  // The skeleton node of each bone point (-1 for none), resolved from the entity's humanoid
  // binding once it has one
  nodes: Int32Array | undefined = undefined;

  constructor(props: WakeEmitterProps) {
    super(WakeEmitterComponent.componentName);
    this.assign(props);
  }

  recreate(props: WakeEmitterProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.points = [];
    this.striker = undefined;
    this.previous = new Float32Array(0);
    this.primed = false;
    this.nodes = undefined;
  }

  private assign({ points, striker }: WakeEmitterProps): void {
    this.points = points;
    this.striker = striker;
    this.previous = new Float32Array(points.length * 3);
    this.primed = false;
  }
}
