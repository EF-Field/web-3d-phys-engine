import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

export interface AirWaveProps {
  // Metres, relative to its entity's position: the curve the tube lies about (x, y, z per point)
  arc: ArrayLike<number>;
  // m: the tube's radius
  radius: number;
  // m/s
  velocity: Physics.Vec3;
  // m/s: the speed through the air at which it has spread into it
  endSpeed: number;
  // Of its speed into the ground, what it turns back with off it
  restitution: number;
}

/**
 * A wave of air thrown off a blade's sweep (an air wave, "sword qi"), an entity of its own
 * (createAirWaveEntity): a tube of air `radius` thick about `arc`, moving at `velocity`, whose
 * momentum is not yet the air's around it. AirWaveSystem moves it by the line puff law
 * (Physics.Fluid.Puff): it hands the air it draws in its momentum (`shed`, the last step's),
 * widens and slows, turns back off the ground at `restitution`, and is gone once it moves through the air no
 * faster than `endSpeed`. It acts only as air: what lies within it feels the air moving at its
 * velocity.
 */
export class AirWaveComponent extends Component {
  static componentName = 'AirWave';

  arc: Float32Array = new Float32Array(0);
  // m, the arc's length
  length = 0;
  radius = 0;
  // kg: the air of its tube when it was thrown; what it draws in it hands on
  mass = 0;
  velocity: Physics.Vec3 = [0, 0, 0];
  endSpeed = 0;
  restitution = 0;
  // N·s the air around took from it over the last step
  shed: Physics.Vec3 = [0, 0, 0];
  bounced = 0;

  constructor(props: AirWaveProps & { mass: number }) {
    super(AirWaveComponent.componentName);
    this.assign(props);
  }

  recreate(props: AirWaveProps & { mass: number }): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.arc = new Float32Array(0);
    this.length = 0;
    this.radius = 0;
    this.mass = 0;
    this.velocity = [0, 0, 0];
    this.endSpeed = 0;
    this.restitution = 0;
    this.shed = [0, 0, 0];
    this.bounced = 0;
  }

  private assign(props: AirWaveProps & { mass: number }): void {
    this.arc = Float32Array.from(props.arc);
    this.length = arcLength(this.arc);
    this.radius = props.radius;
    this.mass = props.mass;
    this.velocity = [...props.velocity];
    this.endSpeed = props.endSpeed;
    this.restitution = props.restitution;
  }
}

/** The length of a curve given as points (x, y, z each). */
export function arcLength(arc: ArrayLike<number>): number {
  let length = 0;
  for (let i = 3; i + 2 < arc.length; i += 3) {
    length += Math.hypot(arc[i] - arc[i - 3], arc[i + 1] - arc[i - 2], arc[i + 2] - arc[i - 1]);
  }
  return length;
}
