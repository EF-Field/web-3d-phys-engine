import { Component } from '../../core/ecs/Component';

/**
 * That a wave is drawn (WaveViewSystem). It lives on the wave's entity beside what draws it, and
 * goes with the wave.
 */
export class WaveViewComponent extends Component {
  static componentName = 'WaveView';

  constructor() {
    super(WaveViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }
}
