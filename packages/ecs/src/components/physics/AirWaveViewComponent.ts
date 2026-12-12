import { Component } from '../../core/ecs/Component';
import type { Entity } from '../../core/ecs/Entity';

/**
 * What shows an air wave (AirWaveViewSystem): the tube drawn along its arc, and the radius it was
 * thrown with (m), against which it thins. It lives on the wave's entity, so it goes with the
 * wave; the tube belongs to the wave and goes with it too.
 */
export class AirWaveViewComponent extends Component {
  static componentName = 'AirWaveView';

  tube: Entity | undefined = undefined;
  thrownRadius = 0;

  constructor() {
    super(AirWaveViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.tube = undefined;
    this.thrownRadius = 0;
  }
}
