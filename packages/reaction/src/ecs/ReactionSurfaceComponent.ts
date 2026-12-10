import { Component } from '@ecs/core/ecs/Component';
import type { SurfaceOrigin } from '../surface/coupling';
import type { Surface } from '../surface/surface';

export interface ReactionSurfaceProps {
  surface: Surface;
  origin?: SurfaceOrigin;
}

/**
 * The ground of a scene as a carrier: a grid of cells holding a layer of liquid and the heat
 * of the slab under it. The reactive bodies over it shed onto it and stand in it.
 */
export class ReactionSurfaceComponent extends Component {
  static componentName = 'ReactionSurface';

  surface: Surface;
  // Meters, in the bodies' frame: the corner of cell 0, y the ground's level
  origin: SurfaceOrigin;
  // What the bodies and the ground (its layer and its slab) passed each other in the system's
  // last update, into the bodies: W of heat, kg/s of liquid soaked up, and kg/s the bodies shed onto it
  heat = 0;
  soaked = 0;
  shed = 0;
  // kg the layer has given the open air since the surface was set, less what condensed on it
  vapor = 0;

  constructor(props: ReactionSurfaceProps) {
    super(ReactionSurfaceComponent.componentName);
    this.surface = props.surface;
    this.origin = props.origin ?? [0, 0, 0];
  }
}
