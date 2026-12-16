import type { VfxEffect } from '@renderer/assets/vfx/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WindMotorComponent } from '../../../components/physics/WindMotorComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { ParticleEffectComponent } from '../../../components/rendering/ParticleEffectComponent';
import { ParticleRenderComponent } from '../../../components/rendering/ParticleRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { EffectWindSystem } from '../EffectWindSystem';
import { ParticleSimulationSystem } from '../ParticleSimulationSystem';
import { effect, resources } from '../particles/__tests__/fixtures';

const UNIT = 10;

// A ball on a node two metres ahead, scaled 3, blowing for the clip's first two frames as its
// node runs on a metre a frame
const gust: VfxEffect = {
  ...effect(),
  nodes: [
    ...effect().nodes,
    {
      name: 'wind',
      parent: 0,
      position: [0, 0, 2],
      rotation: [0, 0, 0, 1],
      scale: [3, 3, 3],
      active: true,
    },
  ],
  logic: { duration: 2, loop: false, delay: 0, fadeOut: 0 },
  windMotors: [
    {
      node: 1,
      enabled: true,
      speed: 15,
      ramp: 0.2,
      inward: false,
      shape: 'ball',
      radius: 1,
      angle: 360,
    },
  ],
  animations: [
    {
      clip: 'wind',
      rate: 10,
      frames: 4,
      loop: false,
      speed: 1,
      tracks: [
        {
          node: 1,
          position: [0, 0, 2, 0, 0, 3, 0, 0, 4, 0, 0, 5],
          wind: { enabled: [1, 1, 0, 0] },
        },
      ],
    },
  ],
};

describe('EffectWindSystem', () => {
  let world: World;
  let playing: Entity;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ParticleSimulationSystem());
    world.addSystem(new EffectWindSystem());
    const scene = world.createEntity('other');
    const actions = new WorldActionsComponent();
    actions.unit = UNIT;
    scene.addComponent(actions);
    world.addEntity(scene);
    playing = world.createEntity('effect');
    playing.addComponent(
      world.createComponent(ParticleEffectComponent, {
        effect: gust,
        resources,
        clock: { kind: 'free' },
      }),
    );
    playing.addComponent(world.createComponent(ParticleRenderComponent, undefined as never));
    playing.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [5, 0, 0],
        rotation: [0, 0, 0],
        scale: [UNIT, UNIT, UNIT],
      }),
    );
    world.addEntity(playing);
  });

  const winds = () => world.getEntitiesWithComponents([WindMotorComponent]);

  it('runs each motor as a wind entity where its clips pose it, while it is enabled', async () => {
    await world.updateRender(0.01);
    expect(winds()).toHaveLength(1);
    const [wind] = winds();
    const { motor, forward } = wind.getComponent<WindMotorComponent>('WindMotor');
    expect(motor).toMatchObject({ kind: 'ball', speed: 15 });
    expect(motor.kind === 'ball' && motor.radius).toBeCloseTo(3);
    expect(forward).toEqual([0, 1]);
    const at = () =>
      wind.getComponent<Transform3DComponent>(Transform3DComponent.componentName).position;
    const then = at()[2];
    expect(then).toBeCloseTo(21, 0);
    await world.updateRender(0.1);
    expect(winds()[0].id).toBe(wind.id);
    expect(at()[2] - then).toBeCloseTo(10, 0);
    await world.updateRender(0.1);
    expect(winds()).toHaveLength(0);
  });

  it('takes a wind away with the effect that blows it', async () => {
    await world.updateRender(0.01);
    expect(winds()).toHaveLength(1);
    world.removeEntity(playing);
    await world.updateRender(0.01);
    expect(winds()).toHaveLength(0);
  });
});
