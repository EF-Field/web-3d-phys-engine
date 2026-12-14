import { Component } from '../../core/ecs/Component';

/**
 * Whether a scene's strikes throw air waves (AirWaveComponent): with it off, a sweep that ends
 * throws none, and those flying fly on until they are spent. A scene without it throws none.
 */
export class AirWaveSettingsComponent extends Component {
  static componentName = 'AirWaveSettings';

  thrown = false;

  constructor(thrown = false) {
    super(AirWaveSettingsComponent.componentName);
    this.thrown = thrown;
  }

  recreate(thrown = false): void {
    this.reset();
    this.thrown = thrown;
  }

  reset(): void {
    super.reset();
    this.thrown = false;
  }
}
