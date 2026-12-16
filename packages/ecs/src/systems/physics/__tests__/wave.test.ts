import { Physics } from '@physics';
import { beforeEach, describe, expect, it } from 'vitest';
import { WaveComponent } from '../../../components/physics/WaveComponent';
import { WorldActionsComponent } from '../../../components/physics/WorldActionsComponent';
import { World } from '../../../core/ecs/World';
import { createWaveEntity } from '../../../entities/areaEffects/wave';
import { WaveSystem } from '../WaveSystem';
import { kickVelocity } from '../props/facts/kick';

const UNIT = 4;

describe('a wave', () => {
  let world: World;
  let out: WorldActionsComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new WaveSystem());
    out = new WorldActionsComponent();
    out.unit = UNIT;
    const scene = world.createEntity('object');
    scene.addComponent(out);
    world.addEntity(scene);
  });

  it('is none for an impact too weak to move its medium visibly', () => {
    expect(
      createWaveEntity(world, { center: [0, 0, 0], medium: 'ground', energy: 1e-3 }),
    ).toBeUndefined();
  });

  it('through the ground throws the ground its front passes over, ring after ring, each place once, until its reach', async () => {
    const entity = createWaveEntity(world, {
      center: [UNIT, 0, 0],
      medium: 'ground',
      energy: 500,
    })!;
    const wave = entity.getComponent<WaveComponent>(WaveComponent.componentName);
    const reach = wave.reach;
    let last = 0;
    for (let i = 0; i < 200 && world.getEntitiesWithComponents([WaveComponent]).length; i++) {
      await world.updateRender(1 / 60);
    }
    expect(world.getEntitiesWithComponents([WaveComponent])).toHaveLength(0);
    const rings = out.dealt.filter((action) => action.kind === 'kick');
    expect(rings.length).toBeGreaterThan(1);
    let speed = Infinity;
    for (const ring of rings) {
      if (ring.kind !== 'kick' || ring.shape.kind !== 'compound') throw new Error('not a ring');
      const solid = ring.shape.parts[0].solid;
      if (solid.kind !== 'sector') throw new Error('not a ring');
      expect(solid.inner).toBeCloseTo(last, 9);
      last = solid.radius;
      expect(ring.shape.at).toEqual([UNIT, 0, 0]);
      expect(ring.jolt?.center).toEqual([UNIT, 0, 0]);
      // Slower the further out
      expect(ring.velocity[1]).toBeLessThan(speed);
      speed = ring.velocity[1];
    }
    expect(last).toBeCloseTo(reach * UNIT, 9);
    expect(speed).toBeCloseTo(Physics.Wave.speedAt(500, reach - 40 / 60 / 2, wave.law), 1);
  });

  it('through the air throws nothing: its air blows what it reaches', async () => {
    createWaveEntity(world, { center: [0, 0, 0], medium: 'air', energy: 500, width: 1 });
    for (let i = 0; i < 30; i++) await world.updateRender(1 / 60);
    expect(out.dealt).toHaveLength(0);
  });

  it('throws what it reaches its speed’s way, part of it out from where it set off', () => {
    const out = [0, 0, 0];
    kickVelocity(
      out,
      0,
      {
        region: { kind: 'sphere', center: [0, 0, 0], radius: 10 },
        velocity: [0, 2, 0],
        spread: 0,
        ballistic: false,
        jolt: { outward: 0.3, center: [1, 0, 0] },
      },
      { next: () => 0 } as never,
      [1, 0, 3],
    );
    expect(out[0]).toBeCloseTo(0, 12);
    expect(out[1]).toBeCloseTo(1.4, 12);
    expect(out[2]).toBeCloseTo(0.6, 12);
  });
});
