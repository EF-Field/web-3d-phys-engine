import { Component } from '../../core/ecs/Component';

export interface BlastProps {
  // J
  energy: number;
  // Of its energy, the part that goes into the ground; the rest goes into the air
  ground: number;
}

/**
 * A blast about to go off on the ground, an entity of its own (createBlastEntity) where it does:
 * an explosion, a body or a fist hitting the ground, an air blade breaking on it. Its energy goes
 * into the ground and the air there, a wave through each running out from it. BurstSystem sets it
 * off and removes it.
 */
export class BlastComponent extends Component {
  static componentName = 'Blast';

  energy: number = 0;
  ground: number = 0;

  constructor(props: BlastProps) {
    super(BlastComponent.componentName);
    this.assign(props);
  }

  recreate(props: BlastProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.energy = 0;
    this.ground = 0;
  }

  private assign(props: BlastProps): void {
    this.energy = props.energy;
    this.ground = props.ground;
  }
}
