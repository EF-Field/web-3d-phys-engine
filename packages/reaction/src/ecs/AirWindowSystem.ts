import { PlayerControlComponent } from '@ecs/components/movement/PlayerControlComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import { shiftAir, windowShift } from '../air/window';
import { ReactionMediumComponent } from './ReactionMediumComponent';

/**
 * Keeps the air's window on the player's character (`airFollowsPlayer`): the grid is a box of
 * cells in an atmosphere without end, and it lies where what stirs the air is. It moves by whole
 * cells ahead of everything that reads where the grid lies this update, so the air in it stays
 * where it is in the world.
 */
export class AirWindowSystem extends System {
  static readonly systemName = 'AirWindowSystem';

  constructor() {
    super(AirWindowSystem.systemName, SystemPriorities.REACTION_WINDOW, 'logic');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    const air = scene?.air;
    if (!scene || !air || !scene.airFollowsPlayer) return;
    const at = this.world
      .getEntitiesWithComponents([PlayerControlComponent])[0]
      ?.tryGetComponent(Transform3DComponent)?.position;
    if (!at) return;
    const { unit, offset } = scene.placement;
    const [dx, dz] = windowShift(air, [
      (at[0] - offset[0]) / unit,
      (at[1] - offset[1]) / unit,
      (at[2] - offset[2]) / unit,
    ]);
    if (dx === 0 && dz === 0) return;
    const field = scene.simulatedAir();
    if (field) field.shift(dx, dz);
    else shiftAir(air, dx, dz);
  }
}
