import { AirFlowComponent } from '../../components/physics/AirFlowComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { VortexComponent } from '../../components/physics/VortexComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';
import { airFlowVelocity } from './airFlow';
import { WorldActionsComponent } from '../../components/physics/WorldActionsComponent';
import { driftVortex, vortexSpent } from './vortex';

/**
 * Keeps the vortices the blades shed (VortexComponent), each frame: their loops age and their
 * cores spread (Physics.Fluid.Vortex), where a grid carries the air their rungs ride its flow,
 * and one whose energy has run out (its core spread over it) has fallen apart and is removed. Runs ahead of the sweeps, so a loop shed this
 * frame is as old as nothing when what it moves reads it.
 */
export class VortexSystem extends System {
  static readonly systemName = 'VortexSystem';

  constructor() {
    super(VortexSystem.systemName, SystemPriorities.VORTICES, 'render');
  }

  update(deltaTime: number): void {
    if (!(deltaTime > 0)) return;
    const field = this.world
      .getEntitiesWithComponents([AirFlowComponent])[0]
      ?.tryGetComponent(AirFlowComponent)?.field;
    // Metres: the cells of the grid that carries the air, none without one
    const cell = field ? field.cellSize : Infinity;
    const unit =
      this.world
        .getEntitiesWithComponents([WorldActionsComponent])[0]
        ?.tryGetComponent(WorldActionsComponent)?.unit ?? 1;
    for (const entity of this.world.getEntitiesWithComponents([
      VortexComponent,
      Transform3DComponent,
    ])) {
      const vortex = entity.getComponent<VortexComponent>(VortexComponent.componentName);
      for (let i = 0; i < vortex.age.length; i++) vortex.age[i] += deltaTime;
      if (field) {
        const { position } = entity.getComponent<Transform3DComponent>(
          Transform3DComponent.componentName,
        );
        driftVortex(
          vortex,
          position,
          (out, point) => airFlowVelocity(out, field, point),
          deltaTime,
        );
      }
      if (vortex.age.length > 0 && vortexSpent(vortex, cell, unit)) {
        this.world.removeEntity(entity);
      }
    }
  }
}
