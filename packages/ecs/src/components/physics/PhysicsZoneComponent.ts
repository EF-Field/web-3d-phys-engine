import type { Physics } from '@physics';
import { Component } from '../../core/ecs/Component';

/**
 * How a place's physics is worked out. `simple` choreographs outcomes: what a move does to the
 * loose props is set by coefficients tuned to look right. `simulated` integrates conserved
 * quantities: momentum and forces move the props, the air is a grid of cells that carries its
 * own momentum, and coefficients enter only at the sources. A simulated place needs the
 * simulated air: it is where that air's grid lies.
 */
export type PhysicsLevel = 'simple' | 'simulated';

/**
 * Where a zone holds, world units: a volume, everywhere, or wherever the scene's simulated air
 * has its grid (AirFlowComponent) — the window that follows the controlled character.
 */
export type PhysicsZoneRegion = Physics.Volume.Shape | 'everywhere' | 'airGrid';

export interface PhysicsZoneProps {
  level: PhysicsLevel;
  region: PhysicsZoneRegion;
  // Where zones overlap, the highest holds
  priority?: number;
}

/**
 * A place whose physics is worked out at a level (PhysicsLevel). Each loose prop is worked out
 * at the level of the highest zone it lies in, every step, by that level's model alone; where no
 * zone lies the level is `simple`. A prop crossing into another zone is taken up by that zone's
 * model as it stands: its momentum may not carry over smoothly, the two models being different
 * physics.
 */
export class PhysicsZoneComponent extends Component {
  static componentName = 'PhysicsZone';

  level: PhysicsLevel = 'simple';
  region: PhysicsZoneRegion = 'everywhere';
  priority = 0;

  constructor(props: PhysicsZoneProps) {
    super(PhysicsZoneComponent.componentName);
    this.assign(props);
  }

  recreate(props: PhysicsZoneProps): void {
    this.reset();
    this.assign(props);
  }

  reset(): void {
    super.reset();
    this.level = 'simple';
    this.region = 'everywhere';
    this.priority = 0;
  }

  private assign(props: PhysicsZoneProps): void {
    this.level = props.level;
    this.region = typeof props.region === 'string' ? props.region : structuredClone(props.region);
    this.priority = props.priority ?? 0;
  }
}
