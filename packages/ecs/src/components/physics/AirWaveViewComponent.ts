import { Component } from '../../core/ecs/Component';

/**
 * That an air blade is drawn (AirWaveViewSystem). It lives on the blade's entity beside what
 * draws it, and goes with the blade.
 */
export class AirWaveViewComponent extends Component {
  static componentName = 'AirWaveView';

  constructor() {
    super(AirWaveViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }
}
