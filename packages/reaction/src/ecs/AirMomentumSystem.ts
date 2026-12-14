import { AirFlowComponent } from '@ecs/components/physics/AirFlowComponent';
import { ForceFieldComponent } from '@ecs/components/physics/ForceFieldComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { dealtSince, WorldActionsComponent } from '@ecs/components/physics/WorldActionsComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { forceFieldActs, forceFieldStill } from '@ecs/entities/areaEffects/forceField';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import type { Air } from '../air/air';
import { gatherForces } from '../air/forces';
import { airFlowOf, forcesOf, pushesOf, type SceneForceField } from './worldFlow';

/**
 * The air's momentum with the rest of the scene: what the casts and moves dealt it by their
 * momentum (WorldActionsComponent: pushes, blasts) become pushes the air takes at its next step,
 * the force fields laid in the scene (ForceFieldComponent) damp its cells, and the air's
 * flow is handed out as the scene's wind (AirFlowComponent). The fields' forces are gathered into
 * the cells anew only when an entity or a component comes or goes (World.structure: a field stays
 * as it was laid), a field's delay ends or the grid moves (Air.moves). Momentum is an input of the air's step and kept
 * in no book, so this needs no part in the reaction step's settlement; it runs whether or not
 * the reactions are paused.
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
    const { air, placement } = scene;
    const actions = this.world
      .getEntitiesWithComponents([WorldActionsComponent])[0]
      ?.tryGetComponent(WorldActionsComponent);
    // What was dealt while there was no grid is not the air's: a grid laid later starts from now
    const dealt = actions ? takeDealt(scene, actions) : [];
    if (!air) return;
    const structure = this.world.structure;
    const fields = this.forceFields(actions?.unit ?? 1);
    const at = scene.forcesGathered;
    if (
      !at ||
      at.air !== air ||
      at.structure !== structure ||
      at.moves !== air.moves ||
      at.acting !== fields.length
    ) {
      scene.forces = gatherForces(air, forcesOf(fields, placement));
      scene.forcesGathered = { air, structure, moves: air.moves, acting: fields.length };
    }
    if (dealt.length > 0) scene.pushes.push(...pushesOf(dealt, placement));
  }

  private forceFields(unit: number): SceneForceField[] {
    return this.world
      .getEntitiesWithComponents([ForceFieldComponent, Transform3DComponent])
      .filter(forceFieldActs)
      .map((entity) => {
        const field = entity.getComponent<ForceFieldComponent>(ForceFieldComponent.componentName);
        return { shape: forceFieldStill(entity, unit), damping: field.damping };
      });
  }
}

// What was dealt since the scene's air last read the scene's actions; a record it has not read
// before it reads from now on
function takeDealt(scene: ReactionMediumComponent, actions: WorldActionsComponent) {
  const taken =
    scene.actionsTaken?.actions === actions ? scene.actionsTaken.serial : actions.serial;
  scene.actionsTaken = { actions, serial: actions.serial };
  return dealtSince(actions, taken);
}
