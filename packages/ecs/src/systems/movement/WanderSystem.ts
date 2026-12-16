import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { WanderComponent } from '../../components/movement/WanderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

// Its goal is reached within this share of the radius it wanders
const REACHED = 0.08;
// A walk takes this many times what its length takes at the walk's speed before it is given up:
// something stands in the way
const PATIENCE = 1.8;

// Seconds a way must take at a run to be run
const RUN_AT_LEAST = 1;

/**
 * Walks the characters that wander (WanderComponent): each stands a while, walks or runs to a place
 * at random about its home, and stands again once there or when it cannot get there.
 */
export class WanderSystem extends System {
  constructor() {
    super('WanderSystem', SystemPriorities.WANDER, 'render');
  }

  update(deltaTime: number): void {
    for (const entity of this.world.getEntitiesWithComponents([
      WanderComponent,
      MoveIntentComponent,
      CharacterMovementComponent,
      Transform3DComponent,
    ])) {
      const wander = entity.getComponent<WanderComponent>(WanderComponent.componentName);
      const intent = entity.getComponent<MoveIntentComponent>(MoveIntentComponent.componentName);
      const { ground, tuning } = entity.getComponent<CharacterMovementComponent>(
        CharacterMovementComponent.componentName,
      );
      intent.gait = wander.gait;
      intent.steer = false;
      intent.direction[0] = 0;
      intent.direction[1] = 0;
      // Not placed yet: it stands
      if (!ground) continue;
      wander.left -= deltaTime;
      if (wander.goal) {
        const x = wander.goal[0] - ground[0];
        const z = wander.goal[1] - ground[2];
        const distance = Math.hypot(x, z);
        if (distance > REACHED * wander.radius && wander.left > 0) {
          intent.direction[0] = x / distance;
          intent.direction[1] = z / distance;
          continue;
        }
        wander.goal = undefined;
        const [least, most] = wander.rest;
        wander.left = least + Math.random() * (most - least);
      } else if (wander.left <= 0) {
        const angle = 2 * Math.PI * Math.random();
        const out = wander.radius * Math.sqrt(Math.random());
        const goal: [number, number] = [
          wander.home[0] + out * Math.cos(angle),
          wander.home[1] + out * Math.sin(angle),
        ];
        wander.goal = goal;
        intent.steer = true;
        const scale = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
          .scale[0];
        const distance = Math.hypot(goal[0] - ground[0], goal[1] - ground[2]);
        const far = distance > RUN_AT_LEAST * tuning.gaitSpeeds.run * scale;
        wander.gait = far && Math.random() < wander.runs ? 'run' : 'walk';
        intent.gait = wander.gait;
        wander.left = (PATIENCE * distance) / (tuning.gaitSpeeds[wander.gait] * scale) + 1;
      }
    }
  }
}
