import { CharacterMovementComponent } from '../../components/movement/CharacterMovementComponent';
import { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { WanderComponent, type WanderAct } from '../../components/movement/WanderComponent';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../components/rendering/AnimGraphComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

// Its goal is reached within this share of the radius it wanders
const REACHED = 0.08;
// A walk takes this many times what its length takes at the walk's speed before it is given up:
// something stands in the way
const PATIENCE = 1.8;

// Seconds a way must take at a run to be run
const RUN_AT_LEAST = 1;
// How often it does one of its acts before it walks on
const ACTS = 0.7;
// How far from home an act may take it, in the radii it wanders: a charge goes further than a walk
const STRAY = 3;

/**
 * Walks the characters that wander (WanderComponent): each stands a while, walks or runs to a place
 * at random about its home, and stands again once there or when it cannot get there. Before it walks
 * on it may do one of its acts.
 */
export class WanderSystem extends System {
  constructor() {
    super('WanderSystem', SystemPriorities.WANDER, 'render');
  }

  update(deltaTime: number): void {
    const random = () => this.world.replay.random();
    for (const entity of this.world.getEntitiesWithComponents([
      WanderComponent,
      MoveIntentComponent,
      CharacterMovementComponent,
      Transform3DComponent,
    ])) {
      const wander = entity.getComponent<WanderComponent>(WanderComponent.componentName);
      const intent = entity.getComponent<MoveIntentComponent>(MoveIntentComponent.componentName);
      const { ground, yaw, tuning } = entity.getComponent<CharacterMovementComponent>(
        CharacterMovementComponent.componentName,
      );
      const scale = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
        .scale[0];
      intent.gait = wander.gait;
      intent.steer = false;
      intent.direction[0] = 0;
      intent.direction[1] = 0;
      // Not placed yet: it stands
      if (!ground) continue;
      wander.left = (wander.left ?? wander.pause(random)) - deltaTime;
      if (wander.goal) {
        const x = wander.goal[0] - ground[0];
        const z = wander.goal[1] - ground[2];
        const distance = Math.hypot(x, z);
        if (distance > REACHED * wander.radius && wander.left > 0) {
          intent.direction[0] = x / distance;
          intent.direction[1] = z / distance;
          continue;
        }
        wander.stand(wander.pause(random));
        wander.acted = false;
      } else if (wander.left <= 0) {
        const graph = entity.tryGetComponent(AnimGraphComponent)?.graph;
        const act =
          graph && !wander.acted && random() < ACTS
            ? actFrom(wander, ground, yaw, scale, random)
            : undefined;
        if (graph && act) {
          graph.trigger(act.trigger);
          wander.stand(act.seconds + wander.pause(random));
          wander.acted = true;
          continue;
        }
        const angle = 2 * Math.PI * random();
        const out = wander.radius * Math.sqrt(random());
        const goal: [number, number] = [
          wander.home[0] + out * Math.cos(angle),
          wander.home[1] + out * Math.sin(angle),
        ];
        wander.goal = goal;
        intent.steer = true;
        const distance = Math.hypot(goal[0] - ground[0], goal[1] - ground[2]);
        const far = distance > RUN_AT_LEAST * tuning.gaitSpeeds.run * scale;
        wander.gait = far && random() < wander.runs ? 'run' : 'walk';
        intent.gait = wander.gait;
        wander.left = (PATIENCE * distance) / (tuning.gaitSpeeds[wander.gait] * scale) + 1;
      }
    }
  }
}

// One of its acts that leaves it near enough to its home
function actFrom(
  { acts, home, radius }: WanderComponent,
  ground: ArrayLike<number>,
  yaw: number,
  scale: number,
  random: () => number,
): WanderAct | undefined {
  const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
  const near = acts.filter(({ travel: [x, z] }) => {
    const toX = ground[0] + scale * (x * cos + z * sin) - home[0];
    const toZ = ground[2] + scale * (z * cos - x * sin) - home[1];
    return Math.hypot(toX, toZ) <= STRAY * radius;
  });
  return near[Math.floor(random() * near.length)];
}
