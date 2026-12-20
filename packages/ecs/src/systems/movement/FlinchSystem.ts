import { FlinchComponent } from '../../components/movement/FlinchComponent';
import { WanderComponent } from '../../components/movement/WanderComponent';
import { BreakableComponent } from '../../components/physics/BreakableComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

// The share of what breaks a body under which it does not feel a blow
const FELT = 0.05;

/**
 * Has the bodies that can (FlinchComponent) flinch under the last frame's blow that did not break
 * them, the harder the nearer it came to it. One that flinches does so again only under a harder
 * blow: a blade lands its own on every frame it passes through.
 */
export class FlinchSystem extends System {
  constructor() {
    super('FlinchSystem', SystemPriorities.FLINCH, 'render');
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([
      FlinchComponent,
      BreakableComponent,
      AnimGraphComponent,
    ])) {
      const flinch = entity.getComponent<FlinchComponent>(FlinchComponent.componentName);
      const body = entity.getComponent<BreakableComponent>(BreakableComponent.componentName);
      const { graph } = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
      flinch.left = Math.max(flinch.left - deltaTime, 0);
      const share = body.withstood / body.threshold;
      const { levels } = flinch;
      if (!graph || levels.length === 0 || !(share >= FELT)) continue;
      const level = Math.min(Math.floor(share * levels.length), levels.length - 1);
      if (flinch.left > 0 && level <= flinch.level) continue;
      const moves = levels[level];
      const move = moves[Math.floor(this.world.replay.random() * moves.length)];
      graph.trigger(move.trigger);
      flinch.level = level;
      flinch.left = move.seconds;
      entity.tryGetComponent(WanderComponent)?.stand(move.seconds);
    }
  }
}
