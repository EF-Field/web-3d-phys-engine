import { FieldSimulationComponent } from '@ecs/components/rendering/FieldSimulationComponent';
import { Component } from '@ecs/core/ecs/Component';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import { SurfaceField } from '../gpu/SurfaceField';
import type { SurfaceOrigin } from '../surface/coupling';
import type { ReactionMediumComponent } from './ReactionMediumComponent';
import type { Surface } from '../surface/surface';

export interface ReactionSurfaceProps {
  surface: Surface;
  origin?: SurfaceOrigin;
  // The GPU takes the surface's step (see `surfaceSimulation`)
  gpu?: boolean;
}

/**
 * The ground of a scene as a carrier: a grid of cells holding a layer of liquid and the heat
 * of the slab under it. The reactive bodies over it shed onto it and stand in it.
 */
export class ReactionSurfaceComponent extends Component {
  static componentName = 'ReactionSurface';
  // One of a scene and holding its whole state: a removed one is not kept for another scene
  static poolConfig = { initialSize: 0, maxSize: 0 };

  surface: Surface;
  // Meters, in the bodies' frame: the corner of cell 0, y the ground's level
  origin: SurfaceOrigin;
  // What the bodies and the ground (its layer and its slab) passed each other in the system's
  // last update, into the bodies: W of heat, kg/s of liquid soaked up, and kg/s the bodies shed onto it
  heat = 0;
  soaked = 0;
  shed = 0;
  // kg the layer has given the air since the surface was set, less what condensed on it
  vapor = 0;
  gpu: boolean;
  // The air the layer lies under where the scene's air has a place, as the system sampled it
  medium?: Medium;
  // The surface as the GPU steps it, `surface` its mirror; the system's, see `simulated`
  field?: SurfaceField;

  constructor(props: ReactionSurfaceProps) {
    super(ReactionSurfaceComponent.componentName);
    this.surface = props.surface;
    this.origin = props.origin ?? [0, 0, 0];
    this.gpu = props.gpu ?? false;
  }

  /** The GPU's hold of the surface as it is now (a replaced surface is taken up anew), if asked for. */
  simulated(rules: Rules): SurfaceField | undefined {
    if (!this.gpu) return undefined;
    if (this.field?.surface !== this.surface) this.field = new SurfaceField(rules, this.surface);
    return this.field;
  }
}

/**
 * What an entity with a `gpu` surface carries beside it: the frame's steps of the surface, as
 * the reaction system left them owed, under the scene's medium. A closed gas is settled with
 * the surface cell by cell and step by step, which the system does on the CPU.
 */
export function surfaceSimulation(
  ground: ReactionSurfaceComponent,
  scene: ReactionMediumComponent,
): FieldSimulationComponent {
  return new FieldSimulationComponent({
    frame: (entityId) => {
      const { field } = ground;
      if (!field || field.surface !== ground.surface || scene.gas) return undefined;
      return field.frame(entityId, ground.medium ?? scene.medium);
    },
  });
}
