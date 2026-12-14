import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { System } from '@ecs/core/ecs/System';
import type { Carrier } from '../world/types';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactionSurfaceComponent } from './ReactionSurfaceComponent';
import { ReactiveBodyComponent } from './ReactiveBodyComponent';

/**
 * Has the scene's reactions stepped (ReactionMediumComponent.reactions) on what the entities
 * carry: every reactive body and, with them, the loose props that react, through the scene's
 * medium and over the ground where there is one.
 */
export class ReactionSystem extends System {
  constructor() {
    super('ReactionSystem', SystemPriorities.REACTION, 'logic');
  }

  update(deltaTime: number): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    if (!scene || scene.paused) return;
    const carriers: Carrier[] = [];
    for (const entity of this.world.getEntitiesWithComponents([ReactiveBodyComponent])) {
      const reactive = entity.tryGetComponent(ReactiveBodyComponent);
      if (reactive) carriers.push(reactive);
    }
    const ground = this.world
      .getEntitiesWithComponents([ReactionSurfaceComponent])[0]
      ?.tryGetComponent(ReactionSurfaceComponent);
    scene.reactions.update(scene, carriers, ground, deltaTime);
  }
}
