import type { AnimGraphDef, AnimTransitionDef } from '@animation/graph/graph';
import { AnimGraphInstance, type AnimProgram } from '@animation/graph/program';
import {
  CharacterMovementComponent,
  type MovementTuning,
} from '../components/movement/CharacterMovementComponent';
import { FlinchComponent, type FlinchProps } from '../components/movement/FlinchComponent';
import { LocomotionAnimComponent } from '../components/movement/LocomotionAnimComponent';
import { MoveIntentComponent } from '../components/movement/MoveIntentComponent';
import { WanderComponent, type WanderProps } from '../components/movement/WanderComponent';
import { ColliderComponent } from '../components/physics/ColliderComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { AnimCurvesComponent } from '../components/rendering/AnimCurvesComponent';
import { AnimGraphComponent } from '../components/rendering/AnimGraphComponent';
import { RootMotionComponent } from '../components/rendering/RootMotionComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

const MOVING = 'moving';
const GAIT = 'gait';
// LocomotionAnimSystem numbers the gaits: a walk 1, a run 2
const RUNS = 1.5;
// Seconds from one clip to the next
const BLEND = 0.25;

// Seconds into a flinch: a blow is sudden
const JOLT = 0.08;

export interface RoamClips {
  stand: string;
  walk: string;
  run: string;
  // Moves it does standing, each begun by the trigger of its name
  acts?: readonly string[];
  // and those that cut short whatever it does
  flinches?: readonly string[];
}

/**
 * What any body needs to go about, whatever its skeleton: three loops in place, by name, and the
 * moves it does once, back to standing after each.
 */
export function roamGraph({ acts = [], flinches = [], ...clips }: RoamClips): AnimGraphDef {
  const loops = ['stand', 'walk', 'run'];
  const once = [...new Set([...acts, ...flinches])];
  const transitions: AnimTransitionDef[] = [
    // Ahead of the others: the blow that stops a walk is answered by a flinch, not by standing
    ...flinches.flatMap((to) =>
      [...loops, ...once]
        .filter((from) => from !== to)
        .map((from) => ({ from, to, when: [{ trigger: to }], duration: JOLT })),
    ),
    ...acts.map((to) => ({ from: 'stand', to, when: [{ trigger: to }], duration: BLEND })),
    ...once.map((from) => ({ from, to: 'stand', exitTime: 1, duration: BLEND })),
    ...['walk', 'run'].map((from): AnimTransitionDef => ({
      from,
      to: 'stand',
      when: [{ param: MOVING, op: '==', value: false }],
      duration: BLEND,
    })),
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
    params: {
      [MOVING]: { type: 'bool' },
      [GAIT]: { type: 'float', default: 1 },
      ...Object.fromEntries(once.map((name) => [name, { type: 'trigger' as const }])),
    },
    root: {
      kind: 'stateMachine',
      entry: 'stand',
      states: {
        stand: { kind: 'clip', clip: clips.stand },
        walk: { kind: 'clip', clip: clips.walk },
        run: { kind: 'clip', clip: clips.run },
        ...Object.fromEntries(
          once.map((clip) => [clip, { kind: 'clip' as const, clip, loop: false }]),
        ),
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
  // By level, the lightest first; it takes blows unmoved without
  flinches?: FlinchProps['levels'];
}

/**
 * Sets a skinned entity going about on its own (WanderSystem) with the clips of `program`: its loops
 * are moved by code, its moves by what motion their clips have. Unlike takeCharacterControl it asks nothing of the skeleton.
 */
export function roam(
  world: World,
  entity: Entity,
  { program, body, movement, wander, flinches }: RoamerOptions,
): void {
  const anim = entity.getComponent<AnimGraphComponent>(AnimGraphComponent.componentName);
  anim.graph = new AnimGraphInstance(program);
  anim.pick = undefined;
  anim.playing = true;
  const scale = entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
    .scale[0];
  entity.addComponent(world.createComponent(MoveIntentComponent, {}));
  if (wander) entity.addComponent(world.createComponent(WanderComponent, wander));
  if (flinches) entity.addComponent(world.createComponent(FlinchComponent, { levels: flinches }));
  entity.addComponent(world.createComponent(RootMotionComponent, {}));
  entity.addComponent(world.createComponent(AnimCurvesComponent, {}));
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
