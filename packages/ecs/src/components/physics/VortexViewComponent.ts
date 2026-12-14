import { Component } from '../../core/ecs/Component';

/**
 * That a vortex is drawn (VortexViewSystem). It lives on the vortex's entity beside what draws
 * it, and goes with the vortex.
 */
export class VortexViewComponent extends Component {
  static componentName = 'VortexView';

  constructor() {
    super(VortexViewComponent.componentName);
  }

  recreate(): void {
    this.reset();
  }
}
