import type { LightShadingData } from '@renderer/frame/types';
import { Component } from '../../core/ecs/Component';

export interface LightFamilyDataComponentProps {
  data: LightShadingData;
}

/**
 * What the material families' shading reads of a light beside its LightSource3DComponent
 * (LightShadingData: the shared LightShading, and FamilyLightData, one field per family, each
 * family declaring its own). The engine never looks inside it: the frame's light carries it as it is.
 */
export class LightFamilyDataComponent extends Component {
  static componentName = 'LightFamilyData';

  data: LightShadingData = {};

  constructor(props: LightFamilyDataComponentProps) {
    super(LightFamilyDataComponent.componentName);
    this.data = props.data;
  }

  recreate(props: LightFamilyDataComponentProps): void {
    this.reset();
    this.data = props.data;
  }

  reset(): void {
    super.reset();
    this.data = {};
  }
}
