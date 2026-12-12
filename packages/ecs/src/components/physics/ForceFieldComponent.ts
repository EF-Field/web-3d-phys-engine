import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

export interface ForceFieldProps {
  // World units: the upright cylinder the field fills, standing on its entity's position
  radius: number;
  height: number;
  // m/s² on every mass within
  acceleration: Physics.Vec3;
  // 1/s the motion of every mass within dies away at
  damping: number;
  // Seconds after it is laid before it acts
  delay?: number;
}

/**
 * A force field laid in the world, an entity of its own (createForceFieldEntity): within its
 * cylinder every mass it reaches — the air and every loose prop, however they lie, the bottom of a
 * heap as much as its top — gains `acceleration`, a force per unit mass like gravity's, and its
 * motion dies away at `damping`, from `delay` seconds after it is laid (its age is its
 * LifecycleComponent's) to the end of its lifetime. A body force, not a wind: nothing in the field shields what lies behind it. Characters are not
 * reached. It stays where it was laid until its lifetime ends.
 */
export class ForceFieldComponent extends Component {
  static componentName = 'ForceField';

  radius = 0;
  height = 0;
  acceleration: Physics.Vec3 = [0, 0, 0];
  damping = 0;
  delay = 0;

  constructor(props: ForceFieldProps) {
    super(ForceFieldComponent.componentName);
    this.assign(props);
  }

  recreate(props: ForceFieldProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.radius = 0;
    this.height = 0;
    this.acceleration = [0, 0, 0];
    this.damping = 0;
    this.delay = 0;
  }

  private assign(props: ForceFieldProps): void {
    this.radius = props.radius;
    this.height = props.height;
    this.acceleration = [...props.acceleration];
    this.damping = props.damping;
    this.delay = props.delay ?? 0;
  }
}
