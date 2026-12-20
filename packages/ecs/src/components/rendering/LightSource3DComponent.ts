import { LightType } from '@renderer/frame/types';
import { Component } from '../../core/ecs/Component';

export interface LightSource3DComponentProps {
  type?: LightType;
  // Linear RGB, before intensity
  color?: readonly [number, number, number];
  intensity?: number;
  range?: number;
  direction?: readonly [number, number, number];
  innerConeAngle?: number;
  outerConeAngle?: number;
  castShadows?: boolean;
  lightsScenery?: boolean;
  enabled?: boolean;
}

/**
 * A light placed by its entity's Transform3DComponent: a point or spot light sits at the
 * entity's world position, and a spot or directional light shines along `direction` turned by
 * the entity's world rotation. WebGPURenderSystem extracts every enabled, drawn light (its
 * visibility parent chain applies, as for meshes) into FrameData.scene.lights.
 */
export class LightSource3DComponent extends Component {
  static componentName = 'LightSource';

  type: LightType = LightType.POINT;
  color: [number, number, number] = [1, 1, 1];
  intensity = 1;
  // Beyond it the light contributes nothing; in the units it was authored in, unscaled by the
  // entity's world transform
  range = 10;
  // The axis the light shines along, in the entity's own frame
  direction: [number, number, number] = [0, 0, -1];
  // Full apex angles of a spot light's cone, degrees: full strength inside the inner one,
  // fading to nothing at the outer one
  innerConeAngle = 0;
  outerConeAngle = 45;
  castShadows = false;
  // Lights the scenery too; otherwise only the characters, whose shading takes the light
  lightsScenery = false;
  enabled = true;
  // The share of the light that is on, written by LightGroupSystem while its group fades;
  // a consumer scales everything the light contributes by it
  weight = 1;

  constructor(props: LightSource3DComponentProps = {}) {
    super(LightSource3DComponent.componentName);
    this.apply(props);
  }

  recreate(props: LightSource3DComponentProps = {}): void {
    this.reset();
    this.apply(props);
  }

  reset(): void {
    super.reset();
    this.type = LightType.POINT;
    this.color = [1, 1, 1];
    this.intensity = 1;
    this.range = 10;
    this.direction = [0, 0, -1];
    this.innerConeAngle = 0;
    this.outerConeAngle = 45;
    this.castShadows = false;
    this.lightsScenery = false;
    this.enabled = true;
    this.weight = 1;
  }

  private apply(props: LightSource3DComponentProps): void {
    if (props.type !== undefined) this.type = props.type;
    if (props.color) this.color = [props.color[0], props.color[1], props.color[2]];
    if (props.intensity !== undefined) this.intensity = props.intensity;
    if (props.range !== undefined) this.range = props.range;
    if (props.direction) {
      this.direction = [props.direction[0], props.direction[1], props.direction[2]];
    }
    if (props.innerConeAngle !== undefined) this.innerConeAngle = props.innerConeAngle;
    if (props.outerConeAngle !== undefined) this.outerConeAngle = props.outerConeAngle;
    if (props.castShadows !== undefined) this.castShadows = props.castShadows;
    if (props.lightsScenery !== undefined) this.lightsScenery = props.lightsScenery;
    if (props.enabled !== undefined) this.enabled = props.enabled;
  }
}
