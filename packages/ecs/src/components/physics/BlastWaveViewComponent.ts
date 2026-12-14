import { Component } from '../../core/ecs/Component';

/**
 * That a blast wave is drawn (BlastWaveViewSystem). It lives on the wave's entity beside what draws
 * it, and goes with the wave.
 */
export class BlastWaveViewComponent extends Component {
  static componentName = 'BlastWaveView';

  constructor() {
    super(BlastWaveViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }
}
