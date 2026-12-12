import { Component } from '../../core/ecs/Component';

/** What of the scene's weather a precipitation field shows. */
export type PrecipitationFieldSource = 'snow';

export interface PrecipitationFieldProps {
  source: PrecipitationFieldSource;
  // World units per metre
  unit: number;
}

/**
 * Instances that fall through a box about the camera (InstanceBatch.precipitation: the shader moves
 * them), as many shown as the weather's intensity of `source` asks of the batch's records, and
 * carried by the scene's wind (PrecipitationFieldSystem). Its batches are on the entity's
 * InstanceRenderComponent.
 */
export class PrecipitationFieldComponent extends Component {
  static componentName = 'PrecipitationField';

  source: PrecipitationFieldSource = 'snow';
  unit = 1;

  constructor(props: PrecipitationFieldProps) {
    super(PrecipitationFieldComponent.componentName);
    this.source = props.source;
    this.unit = props.unit;
  }

  recreate(props: PrecipitationFieldProps): void {
    this.reset();
    this.source = props.source;
    this.unit = props.unit;
  }

  reset(): void {
    super.reset();
    this.source = 'snow';
    this.unit = 1;
  }
}
