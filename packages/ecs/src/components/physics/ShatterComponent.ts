import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

const EMPTY: Physics.Volume.Shape = { kind: 'sphere', center: [0, 0, 0], radius: 0 };

export interface ShatterProps {
  // World units, about its entity's position: the place it fills
  region: Physics.Volume.Shape;
  // J/kg: the energy that throws the shards apart, for each body's own
  energy?: number;
}

/**
 * Every body that can break (BreakableComponent) with any of it in a region about to, however much
 * it holds together under: an entity of its own (createShatterEntity) where it acts. BurstSystem
 * gives it and removes it.
 */
export class ShatterComponent extends Component {
  static componentName = 'Shatter';

  region: Physics.Volume.Shape = EMPTY;
  energy: number | undefined = undefined;

  constructor(props: ShatterProps) {
    super(ShatterComponent.componentName);
    this.assign(props);
  }

  recreate(props: ShatterProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.region = EMPTY;
    this.energy = undefined;
  }

  private assign({ region, energy }: ShatterProps): void {
    this.region = structuredClone(region);
    this.energy = energy;
  }
}
