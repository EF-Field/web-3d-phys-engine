import type { FieldJob } from '@renderer/frame/fields';
import { Component } from '../../core/ecs/Component';

/**
 * A field simulation the GPU steps for this entity (renderer compute/fields). `frame` is asked
 * once per presented frame for the frame's job, given the entity's id: what the simulation
 * owes since the last (its steps, what its owner fed it), or nothing when it has no work.
 */
export class FieldSimulationComponent extends Component {
  static componentName = 'FieldSimulation';

  constructor(readonly frame: (entityId: number) => FieldJob | undefined) {
    super(FieldSimulationComponent.componentName);
  }
}
