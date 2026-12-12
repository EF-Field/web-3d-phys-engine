import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { dealtSince, WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { gatherForces } from '../air/forces';
import { airFlowOf, forcesOf, pushesOf } from './worldFlow';

/**
 * The air's momentum with the rest of the scene: what the casts and moves dealt it
 * (WorldActionsComponent: pushes, blasts, kicks) become pushes the air takes at its next step,
 * the forces they hold on it act on its cells, and the air's flow is handed out as the scene's
 * wind (AirFlowComponent). Momentum is an input of the air's step and kept in no book, so this
 * needs no part in the reaction step's settlement; it runs whether or not the reactions are
 * paused.
 */
export class AirMomentumSystem extends System {
  static readonly systemName = 'AirMomentumSystem';

  // What each scene's forces were last gathered into its cells from
  private readonly gathered = new WeakMap<ReactionMediumComponent, string>();
  // The serial of the last action each scene's actions dealt the air
  private readonly taken = new WeakMap<WorldActionsComponent, number>();

  constructor() {
    super(AirMomentumSystem.systemName, SystemPriorities.REACTION_MOMENTUM, 'logic');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    if (!scene) return;
    const flow = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent);
    if (flow) flow.field = scene.air && airFlowOf(scene.air, scene.placement);
    const actions = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    const { air, placement } = scene;
    if (!actions || !air) {
      scene.forces = undefined;
      this.gathered.delete(scene);
      return;
    }
    // The held forces into its cells, gathered anew only when they or the grid's place change
    const held = forcesOf(actions.held, placement);
    const key = JSON.stringify([air.origin, held]);
    if (key !== this.gathered.get(scene)) {
      scene.forces = gatherForces(air, held);
      this.gathered.set(scene, key);
    }
    const dealt = dealtSince(actions, this.taken.get(actions) ?? 0);
    this.taken.set(actions, actions.serial);
    if (dealt.length === 0) return;
    const density = air.reservoir.mass / air.reservoir.volume;
    scene.pushes.push(...pushesOf(dealt, placement, density));
  }
}
