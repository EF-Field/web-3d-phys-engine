import type { AnimGraphDef, AnimTransitionDef } from '@animation/graph/graph';
import { AnimGraphInstance, type AnimProgram } from '@animation/graph/program';
import {
  CharacterMovementComponent,
  type MovementTuning,
} from '../components/movement/CharacterMovementComponent';
import { LocomotionAnimComponent } from '../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../components/movement/MoveIntentComponent';
import { WanderComponent, type WanderProps } from '../components/movement/WanderComponent';
import { ColliderComponent } from '../components/physics/ColliderComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../components/rendering/AnimGraphComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

const MOVING = 'moving';
const GAIT = 'gait';
// LocomotionAnimSystem numbers the gaits: a walk 1, a run 2
const RUNS = 1.5;
// Seconds from one clip to the next
const BLEND = 0.25;

/** Three loops in place, by name: what any body needs to go about, whatever its skeleton. */
export function roamGraph(clips: { stand: string; walk: string; run: string }): AnimGraphDef {
  const transitions: AnimTransitionDef[] = [
    { from: '*', to: 'stand', when: [{ param: MOVING, op: '==', value: false }], duration: BLEND },
    {
      from: '*',
      to: 'walk',
      when: [
        { param: MOVING, op: '==', value: true },
        { param: GAIT, op: '<', value: RUNS },
      ],
      duration: BLEND,
    },
    {
      from: '*',
      to: 'run',
      when: [
        { param: MOVING, op: '==', value: true },
        { param: GAIT, op: '>', value: RUNS },
      ],
      duration: BLEND,
    },
  ];
  return {
    name: 'roam',
    params: { [MOVING]: { type: 'bool' }, [GAIT]: { type: 'float', default: 1 } },
    root: {
      kind: 'stateMachine',
      entry: 'stand',
      states: {
        stand: { kind: 'clip', clip: clips.stand },
        walk: { kind: 'clip', clip: clips.walk },
        run: { kind: 'clip', clip: clips.run },
      },
      transitions,
    },
  };
}

export interface RoamerOptions {
  // A compiled roamGraph, shared by every entity with clips of those names
  program: AnimProgram;
  // An upright capsule standing on the model's origin, in its model units
  body: { radius: number; height: number };
  // In its model units
  movement: MovementTuning;
  // It stays where it stands without
  wander?: WanderProps;
}

/**
 * Sets a skinned entity going about on its own (WanderSystem) with the clips of `program`, moved by
 * code alone. Unlike takeCharacterControl it asks nothing of the skeleton.
 */
export function roam(
  world: World,
  entity: Entity,
  { program, body, movement, wander }: RoamerOptions,
): void {
  const anim = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
  anim.graph = new AnimGraphInstance(program);
  anim.pick = undefined;
  anim.playing = true;
  const scale = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
    .scale[0];
  entity.addComponent(world.createComponent(MoveIntentComponent, {}));
  if (wander) entity.addComponent(world.createComponent(WanderComponent, wander));
  entity.addComponent(
    world.createComponent(CharacterMovementComponent, { tuning: movement, pivot: [0, 0, 0] }),
  );
  entity.addComponent(
    world.createComponent(ColliderComponent, {
      shape3D: {
        kind: 'capsule',
        radius: body.radius * scale,
        height: body.height * scale,
        blocks: true,
      },
    }),
  );
  entity.addComponent(
    world.createComponent(LocomotionAnimComponent, { params: { moving: MOVING, gait: GAIT } }),
  );
}
