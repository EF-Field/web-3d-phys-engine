import { MotionImpulsesComponent } from '@ecs/components/combat/MotionImpulsesComponent';
import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { airFlowOf, pushesOf } from './worldFlow';

/**
 * The air's momentum with the rest of the scene: what the scene's moves gave
 * (MotionImpulsesComponent) becomes pushes the air takes at its next step, and the air's flow
 * is handed out as the scene's wind (AirFlowComponent). Momentum is an input of the air's step
 * and kept in no book, so this needs no part in the reaction step's settlement; it runs whether
 * or not the reactions are paused.
 */
export class AirMomentumSystem extends System {
  static readonly systemName = 'AirMomentumSystem';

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
    const motion = this.world
      .getEntitiesWithComponents([MotionImpulsesComponent])[0]
      ?.tryGetComponent(MotionImpulsesComponent);
    if (!motion || motion.records.length === 0) return;
    if (scene.air) scene.pushes.push(...pushesOf(motion.records, scene.placement));
    motion.records.length = 0;
  }
}
