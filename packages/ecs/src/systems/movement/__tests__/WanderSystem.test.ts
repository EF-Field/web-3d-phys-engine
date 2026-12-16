import type { AnimGraphInstance } from '@animation/graph/program';
import { beforeEach, expect, it } from 'vitest';
import {
  CharacterMovementComponent,
  STILL_TUNING,
} from '../../../components/movement/CharacterMovementComponent';
import { MoveIntentComponent } from '../../../components/movement/MoveIntentComponent';
import { WanderComponent } from '../../../components/movement/WanderComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { World } from '../../../core/ecs/World';
import { WanderSystem } from '../WanderSystem';

let world: World;
let system: WanderSystem;
let intent: MoveIntentComponent;
let movement: CharacterMovementComponent;

beforeEach(() => {
  (World as unknown as { instance: World | undefined }).instance = undefined;
  world = new World();
  system = new WanderSystem();
  world.addSystem(system);
  const entity = world.createEntity('object');
  intent = new MoveIntentComponent();
  movement = new CharacterMovementComponent({
    tuning: { ...STILL_TUNING, gaitSpeeds: { walk: 1.5, run: 4, sprint: 6 } },
    pivot: [0, 0, 0],
  });
  movement.ground = [20, 0, 0];
  entity.addComponent(intent);
  entity.addComponent(movement);
  entity.addComponent(
    new Transform3DComponent({ position: [20, 0, 0], rotation: [0, 0, 0], scale: [4, 4, 4] }),
  );
  entity.addComponent(new WanderComponent({ home: [20, 0], radius: 10, rest: [1, 2] }));
  world.addEntity(entity);
});

// Moves it as it asks for `seconds`, at its walk; returns the farthest it got from home and how
// long it stood
function walk(seconds: number, blocked = false) {
  const dt = 1 / 30;
  let farthest = 0;
  let stood = 0;
  let starts = 0;
  let moving = false;
  for (let t = 0; t < seconds; t += dt) {
    system.update(dt);
    const [x, z] = intent.direction;
    const asks = Math.hypot(x, z) > 0;
    if (asks && !moving) starts++;
    moving = asks;
    if (!asks) stood += dt;
    if (!blocked) {
      movement.ground![0] += x * 6 * dt;
      movement.ground![2] += z * 6 * dt;
    }
    farthest = Math.max(farthest, Math.hypot(movement.ground![0] - 20, movement.ground![2]));
  }
  return { farthest, stood, starts };
}

it('walks about its home and stands between walks', () => {
  const { farthest, stood, starts } = walk(120);
  expect(farthest).toBeGreaterThan(2);
  expect(farthest).toBeLessThanOrEqual(10.3);
  expect(starts).toBeGreaterThan(10);
  expect(stood).toBeGreaterThan(10);
  expect(intent.gait).toBe('walk');
});

it('gives a walk up that something stands in the way of', () => {
  expect(walk(60, true).starts).toBeGreaterThan(3);
});

it('runs the share of its ways asked for, the long ones only', () => {
  const entity = world.getEntitiesWithComponents([WanderComponent])[0];
  const wander = entity.getComponent<WanderComponent>(WanderComponent.componentName);
  wander.runs = 1;
  wander.radius = 60;
  const gaits = new Set<string>();
  for (let i = 0; i < 60; i++) {
    walk(1);
    if (wander.goal) gaits.add(intent.gait);
  }
  expect(gaits).toContain('run');
  // No way within two metres takes a second at a run
  wander.radius = 1;
  wander.goal = undefined;
  wander.left = 0;
  movement.ground = [20, 0, 0];
  for (let i = 0; i < 30; i++) {
    walk(1);
    if (wander.goal) expect(intent.gait).toBe('walk');
  }
});

it('does its acts between walks, one at a time, none that takes it far from home', () => {
  const entity = world.getEntitiesWithComponents([WanderComponent])[0];
  const wander = entity.getComponent<WanderComponent>(WanderComponent.componentName);
  wander.acts = [
    { trigger: 'roar', seconds: 3, travel: [0, 1] },
    // 160 world units at this scale, three radii are 30
    { trigger: 'charge', seconds: 3, travel: [0, 40] },
  ];
  const done: string[] = [];
  const anim = new AnimGraphComponent();
  anim.graph = { trigger: (name: string) => done.push(name) } as unknown as AnimGraphInstance;
  entity.addComponent(anim);
  let starts = 0;
  for (let i = 0; i < 600; i++) {
    const before = done.length;
    walk(1 / 30);
    if (done.length > before) {
      expect(wander.goal).toBeUndefined();
      const { starts: during } = walk(2.9);
      expect(during).toBe(0);
    }
    starts += walk(0.5).starts;
  }
  expect(new Set(done)).toEqual(new Set(['roar']));
  expect(done.length).toBeGreaterThan(5);
  expect(starts).toBeGreaterThan(done.length / 2);
});
