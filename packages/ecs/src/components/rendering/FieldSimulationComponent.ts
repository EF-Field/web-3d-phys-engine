import type { FieldJob, FieldMedium } from '@renderer/frame/fields';
import { Component } from '../../core/ecs/Component';

/**
 * A field simulation the GPU steps for this entity (renderer compute/fields). `frame` is asked
 * once per presented frame for the frame's job, given the entity's id: what the simulation
 * owes since the last (its steps, what its owner fed it), or nothing when it has no work.
 * `medium`, asked every frame, is what of the simulation's cells is drawn as a
 * participating medium (a fog the air holds), if anything.
 */
export class FieldSimulationComponent extends Component {
  static componentName = 'FieldSimulation';

  frame: (entityId: number) => FieldJob | undefined;
  medium: (entityId: number) => FieldMedium | undefined;

  constructor(props: FieldSimulationProps) {
    super(FieldSimulationComponent.componentName);
    this.frame = props.frame;
    this.medium = props.medium ?? idle;
  }

  recreate(props: FieldSimulationProps): void {
    this.reset();
    this.frame = props.frame;
    this.medium = props.medium ?? idle;
  }

  reset(): void {
    super.reset();
    this.frame = idle;
    this.medium = idle;
  }
}

export interface FieldSimulationProps {
  frame: (entityId: number) => FieldJob | undefined;
  medium?: (entityId: number) => FieldMedium | undefined;
}

const idle = (): undefined => undefined;
