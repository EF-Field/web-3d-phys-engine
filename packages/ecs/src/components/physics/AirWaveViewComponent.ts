import { Component } from '../../core/ecs/Component';

/**
 * That an air wave is drawn (AirWaveViewSystem), with the radius it was thrown with (m), against
 * which it thins. It lives on the wave's entity beside what draws it, and goes with the wave.
 */
export class AirWaveViewComponent extends Component {
  static componentName = 'AirWaveView';

  thrownRadius = 0;

  constructor() {
    super(AirWaveViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }

  reset(): void {
    super.reset();
    this.thrownRadius = 0;
  }
}
