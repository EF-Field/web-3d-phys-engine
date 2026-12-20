import { CombatStatesComponent } from '../../components/combat/CombatStatesComponent';
import { ModeModelsComponent } from '../../components/rendering/ModeModelsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { stepCombatStates } from './combatStates';
import { stepShownMode } from './modeModels';

/**
 * Runs each character's combat states (CombatStatesComponent, stepCombatStates): the casts it
 * makes, the modes they open and what those change. On the cast as this frame reports it, like
 * everything else its timeline drives: a mode that draws the character with another model takes
 * over on the frame the timeline stops hiding the character, not one later. A clip played
 * by hand enters no state; its skill's modes are drawn all the same (stepShownMode).
 */
export class CombatStatesSystem extends System {
  constructor() {
    super('CombatStatesSystem', SystemPriorities.COMBAT_STATES, 'render');
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([CombatStatesComponent])) {
      stepCombatStates(this.world, entity, deltaTime);
    }
    for (const entity of this.world.getEntitiesWithComponents([ModeModelsComponent])) {
      stepShownMode(this.world, entity);
    }
  }
}
