import { Component } from '@ecs/core/ecs/Component';

export interface AuthoredLightComponentProps {
  // The intensity the set's data gives the light (its LightSource3DComponent's at creation)
  intensity: number;
}

/**
 * A light of the set as its data has it: what a calibration edit of the light's intensity goes
 * back to.
 */
export class AuthoredLightComponent extends Component {
  static componentName = 'HGRPAuthoredLight';

  intensity = 1;

  constructor(props: AuthoredLightComponentProps) {
    super(AuthoredLightComponent.componentName);
    this.intensity = props.intensity;
  }

  recreate(props: AuthoredLightComponentProps): void {
    this.reset();
    this.intensity = props.intensity;
  }

  reset(): void {
    super.reset();
    this.intensity = 1;
  }
}
