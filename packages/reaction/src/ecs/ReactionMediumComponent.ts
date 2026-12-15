import type { CellForces } from '../air/forces';
import type { Push } from '../air/momentum';
import { FieldSimulationComponent } from '@ecs/components/rendering/FieldSimulationComponent';
import type { WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { Component } from '@ecs/core/ecs/Component';
import type { Air } from '../air/air';
import type { Contact } from '../core/contact';
import type { FlameExposure } from '../core/flame';
import type { GasVolume } from '../core/gas';
import type { Vec3 } from '../core/geometry';
import type { Medium } from '../core/medium';
import type { Rules } from '../core/rules';
import { AirField } from '../gpu/AirField';
import { LocalReactions, type Reactions } from '../world/reactions';
import type { Carrier, CarrierContact, CarrierExposure, CarrierSight } from '../world/types';
import type { WorldPlacement } from './worldFlow';

export interface ReactionMediumProps {
  rules: Rules;
  medium: Medium;
}

/** The walls around an enclosed gas: their temperature (K) and W/K through them. */
export interface Enclosure {
  temperature: number;
  conductance: number;
}

/**
 * The reaction world of a scene, on one entity: the rules every reactive body runs by and the
 * medium they sit in. With `gas` set the medium is that finite volume of gas: the system
 * samples it into `medium` and settles every body's exchange with it. With `air` set (and no
 * `gas`) the medium has a place: every body and the ground see the cells they lie in and settle
 * with those, and `medium` is only what lies beyond radiation (`surroundings`). Without either,
 * `medium` is a boundless reservoir whose values are whatever was written into it.
 */
export class ReactionMediumComponent extends Component {
  static componentName = 'ReactionMedium';
  // One of a scene and holding its whole state: a removed one is not kept for another scene
  static poolConfig = { initialSize: 0, maxSize: 0 };

  rules: Rules;
  medium: Medium;
  // Simulated seconds per second: heat moves slowly at human scale
  timeScale = 1;
  paused = false;
  // Which way the medium's speed carries, a unit vector along the ground
  windDirection: Vec3 = [1, 0, 0];
  // Who touches whom and whose flame reaches whom, as the system found them in its last
  // update from where the bodies are
  contacts: CarrierContact[] = [];
  exposures: CarrierExposure[] = [];
  sights: CarrierSight[] = [];
  gas: GasVolume | undefined = undefined;
  air: Air | undefined = undefined;
  // Where this world's metres lie in the scene, for what the scene reads of the air and gives it
  placement: WorldPlacement = { unit: 1, offset: [0, 0, 0] };
  // The air's window keeps its middle on the player's character (AirWindowSystem)
  airFollowsPlayer = false;
  // N·s the world gives the air before its next step: a blade's sweep, a blast
  pushes: Push[] = [];
  // The magic forces acting on the air's cells now (air/forces.ts), until set again
  forces: CellForces | undefined = undefined;
  // The world's structure, the grid's place and the fields acting the forces were gathered at
  forcesGathered: { air: Air; structure: number; moves: number; acting: number } | undefined =
    undefined;
  // The scene's record of world actions the air takes from, and the serial of the last it took
  actionsTaken: { actions: WorldActionsComponent; serial: number } | undefined = undefined;
  // The GPU takes the air's step (see `airSimulation`)
  airOnGpu = false;
  // The air as the GPU steps it, `air` its mirror; the system's, see `simulatedAir`
  airField?: AirField;
  // Where the scene's reactions are stepped: here, unless the scene is given another
  reactions: Reactions = new LocalReactions();
  enclosure: Enclosure = { temperature: 293.15, conductance: 0 };
  // Where the liquid that condenses out of the gas falls
  basin: Carrier | undefined = undefined;

  constructor(props: ReactionMediumProps) {
    super(ReactionMediumComponent.componentName);
    this.rules = props.rules;
    this.medium = props.medium;
  }

  reset(): void {
    super.reset();
    this.forcesGathered = undefined;
    this.actionsTaken = undefined;
  }

  /** The GPU's hold of the air as it is now (a replaced air is taken up anew), if asked for. */
  simulatedAir(): AirField | undefined {
    if (!this.airOnGpu || !this.air || this.gas) return undefined;
    if (this.airField?.air !== this.air) this.airField = new AirField(this.rules, this.air);
    return this.airField;
  }
}

/**
 * What the scene's entity carries beside it when the GPU steps its air: the frame's steps of
 * the air, as the reaction system left them owed, and the droplets it holds drawn as fog.
 */
export function airSimulation(scene: ReactionMediumComponent): FieldSimulationComponent {
  return new FieldSimulationComponent({
    frame: (entityId) => {
      const field = scene.airField;
      if (!field || field.air !== scene.air || scene.gas) return undefined;
      return field.frame(entityId);
    },
    medium: (entityId) => {
      const field = scene.airField;
      if (!field || field.air !== scene.air || scene.gas) return undefined;
      return field.medium(entityId, scene.placement);
    },
  });
}
