import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';
import type { KickAway, KickLob } from './WorldActionsComponent';

const EMPTY: Physics.Volume.Shape = { kind: 'sphere', center: [0, 0, 0], radius: 0 };

export interface ImpulseProps {
  // World units, about its entity's position: the place it fills
  region: Physics.Volume.Shape;
  // m/s in the world, or the throw each prop is given its own for
  velocity: Physics.Vec3 | KickLob | KickAway;
  // How far apart what it throws flies, a share of its speed
  spread: number;
  // Whether what it lifts flies clear of the air, on its velocity and gravity alone
  ballistic: boolean;
}

/**
 * A body force given all at once, about to be: an entity of its own (createImpulseEntity) where it
 * acts. Every loose prop in its region, however it lies or flies, gains its velocity: a launch, a
 * push, or a pull (each prop thrown to one place). BurstSystem gives it and removes it. The air
 * takes none of it, as of a force field's acceleration (ForceFieldComponent).
 */
export class ImpulseComponent extends Component {
  static componentName = 'Impulse';

  region: Physics.Volume.Shape = EMPTY;
  velocity: Physics.Vec3 | KickLob | KickAway = [0, 0, 0];
  spread: number = 0;
  ballistic: boolean = false;

  constructor(props: ImpulseProps) {
    super(ImpulseComponent.componentName);
    this.assign(props);
  }

  recreate(props: ImpulseProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.region = EMPTY;
    this.velocity = [0, 0, 0];
    this.spread = 0;
    this.ballistic = false;
  }

  private assign(props: ImpulseProps): void {
    this.region = structuredClone(props.region);
    this.velocity = structuredClone(props.velocity);
    this.spread = props.spread;
    this.ballistic = props.ballistic;
  }
}
