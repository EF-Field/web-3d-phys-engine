import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

const EMPTY: Physics.Volume.Shape = { kind: 'sphere', center: [0, 0, 0], radius: 0 };

export interface HeatFieldProps {
  // World units, about its entity's position: the place the heat fills
  region: Physics.Volume.Shape;
  // K of what fills it
  temperature: number;
  // W per m² of a surface in it per K it is hotter than that surface
  conductance: number;
}

/**
 * Heat laid in the world, an entity of its own (createHeatFieldEntity): its region is filled
 * with matter held at `temperature` — a flame when hot, a sink when cold — for its lifetime
 * (its LifecycleComponent's). Whatever carries heat and lies in it exchanges heat with it
 * through its surface, `conductance` W per m² per K; nothing is given at a distance, and what
 * has no surface there takes none. It says nothing of what burns: that is the carrier's own.
 * It stays where it was laid until its lifetime ends.
 */
export class HeatFieldComponent extends Component {
  static componentName = 'HeatField';

  region: Physics.Volume.Shape = EMPTY;
  temperature = 0;
  conductance = 0;

  constructor(props: HeatFieldProps) {
    super(HeatFieldComponent.componentName);
    this.assign(props);
  }

  recreate(props: HeatFieldProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.region = EMPTY;
    this.temperature = 0;
    this.conductance = 0;
  }

  private assign(props: HeatFieldProps): void {
    this.region = structuredClone(props.region);
    this.temperature = props.temperature;
    this.conductance = props.conductance;
  }
}
