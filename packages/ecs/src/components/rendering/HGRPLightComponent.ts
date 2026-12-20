import { Component } from '../../core/ecs/Component';

export interface HGRPLightComponentProps {
  nprType: number;
  nprParams: readonly [number, number, number, number];
  falloffExponent: number;
  specularIntensity: number;
  // The intensity the rig's data gives the light (its LightSource3DComponent's at creation)
  authoredIntensity: number;
}

/**
 * What the HGRP character shading reads of a light beside its LightSource3DComponent: which of the
 * character-light formulas applies (`m_lightNPRType`), that formula's parameter row
 * (`m_lightNPRData`; a fog light's first parameter is its fog alpha), the distance falloff curve
 * (`m_falloffExponent`) and the specular scale. The meanings per type are in the HGRP
 * family's render/lights.ts, which packs them. `authoredIntensity` is the data's intensity, what
 * a calibration edit of the light's intensity goes back to.
 */
export class HGRPLightComponent extends Component {
  static componentName = 'HGRPLight';

  nprType = 0;
  nprParams: [number, number, number, number] = [0, 0, 0, 0];
  falloffExponent = -1;
  specularIntensity = 1;
  authoredIntensity = 1;

  constructor(props: HGRPLightComponentProps) {
    super(HGRPLightComponent.componentName);
    this.apply(props);
  }

  recreate(props: HGRPLightComponentProps): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.nprType = 0;
    this.nprParams = [0, 0, 0, 0];
    this.falloffExponent = -1;
    this.specularIntensity = 1;
    this.authoredIntensity = 1;
  }

  private apply(props: HGRPLightComponentProps): void {
    this.nprType = props.nprType;
    this.nprParams = [...props.nprParams];
    this.falloffExponent = props.falloffExponent;
    this.specularIntensity = props.specularIntensity;
    this.authoredIntensity = props.authoredIntensity;
  }
}
