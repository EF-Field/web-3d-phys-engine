import { beforeEach, expect, it } from 'vitest';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { FlinchComponent } from '../../../components/movement/FlinchComponent';
import { WanderComponent } from '../../../components/movement/WanderComponent';
import { BreakableComponent } from '../../../components/physics/BreakableComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { World } from '../../../core/ecs/World';
import { roamGraph } from '../../../entities/roamer';
import { FlinchSystem } from '../FlinchSystem';

const LENGTHS: Record<string, number> = { stand: 2, walk: 1, run: 1, roar: 3, light: 0.5, hard: 1 };
const clips = (name: string) =>
  ({
    name,
    duration: LENGTHS[name],
    channels: [],
    samplers: [],
    parameters: [],
    events: [],
  }) as never;

let system: FlinchSystem;
let graph: AnimGraphInstance;
let body: BreakableComponent;
let wander: WanderComponent;

beforeEach(() => {
  (World as unknown as { instance: World | undefined }).instance = undefined;
  const world = new World();
  system = new FlinchSystem();
  world.addSystem(system);
  graph = new AnimGraphInstance(
    compileAnimGraph(
      roamGraph({
        stand: 'stand',
        walk: 'walk',
        run: 'run',
        acts: ['roar'],
        flinches: ['light', 'hard'],
      }),
    ),
  );
  body = new BreakableComponent({
    pattern: undefined as never,
    mass: 60,
    threshold: 100,
    scatter: 0,
    energy: 0,
    density: 1,
    lifetime: 1,
  });
  wander = new WanderComponent({ home: [0, 0], radius: 5, rest: [1, 2] });
  const anim = new AnimGraphComponent();
  anim.graph = graph;
  const entity = world.createEntity('object');
  entity.addComponent(body);
  entity.addComponent(anim);
  entity.addComponent(wander);
  entity.addComponent(
    new FlinchComponent({
      levels: [[{ trigger: 'light', seconds: 0.5 }], [{ trigger: 'hard', seconds: 1 }]],
    }),
  );
  world.addEntity(entity);
});

function struck(impulse: number, dt = 0.1) {
  body.withstood = impulse;
  system.update(dt);
  graph.advance(dt, clips);
  body.withstood = 0;
}

it('flinches by how near the blow came to breaking it, and only harder while it does', () => {
  struck(2);
  expect(graph.state).toBe('stand');
  struck(20);
  expect(graph.state).toBe('light');
  struck(30);
  expect(graph.state).toBe('light');
  struck(80);
  expect(graph.state).toBe('hard');
  struck(30);
  expect(graph.state).toBe('hard');
  for (let t = 0; t < 1.2; t += 0.1) struck(0);
  expect(graph.state).toBe('stand');
});

it('stops a walk for as long as the flinch lasts', () => {
  graph.set('moving', true);
  graph.advance(0.1, clips);
  expect(graph.state).toBe('walk');
  wander.goal = [3, 3];
  graph.set('moving', false);
  struck(20);
  expect(graph.state).toBe('light');
  expect(wander.goal).toBeUndefined();
  expect(wander.left).toBe(0.5);
});

it('cuts an act short, which else plays once', () => {
  graph.trigger('roar');
  graph.advance(0.1, clips);
  expect(graph.state).toBe('roar');
  graph.advance(2, clips);
  expect(graph.state).toBe('roar');
  graph.advance(1.1, clips);
  expect(graph.state).toBe('stand');
  graph.trigger('roar');
  graph.advance(0.1, clips);
  struck(20);
  expect(graph.state).toBe('light');
});
