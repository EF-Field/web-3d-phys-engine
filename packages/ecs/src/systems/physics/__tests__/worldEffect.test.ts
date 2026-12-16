import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { beforeEach, describe, expect, it } from 'vitest';
import { AirWaveComponent } from '../../../components/physics/AirWaveComponent';
import { BlastComponent } from '../../../components/physics/BlastComponent';
import { ForceFieldComponent } from '../../../components/physics/ForceFieldComponent';
import { HeatFieldComponent } from '../../../components/physics/HeatFieldComponent';
import { ImpulseComponent } from '../../../components/physics/ImpulseComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { WaveComponent } from '../../../components/physics/WaveComponent';
import { WindMotorComponent } from '../../../components/physics/WindMotorComponent';
import type { World } from '../../../core/ecs/World';
import { createWorldEffect, type WorldEffect } from '../../../entities/areaEffects/worldEffect';
import { createRigidProps } from '../../../entities/rigidProps';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const UNIT = 4;

describe('createWorldEffect', () => {
  let t: PropTestWorld;
  let world: World;

  beforeEach(async () => {
    t = await propTestWorld([], UNIT);
    world = t.world;
  });

  it('makes each effect an entity of its own', () => {
    const region = {
      kind: 'sphere' as const,
      center: [0, 0, 0] as [number, number, number],
      radius: 1,
    };
    const effects: [WorldEffect, { componentName: string }][] = [
      [{ kind: 'blast', energy: 1000, ground: 0.5 }, BlastComponent],
      [{ kind: 'impulse', region, velocity: [0, 1, 0] }, ImpulseComponent],
      [
        {
          kind: 'field',
          region,
          law: { kind: 'uniform', acceleration: [0, 1, 0] },
          damping: 0,
          seconds: 1,
        },
        ForceFieldComponent,
      ],
      [{ kind: 'heat', region, temperature: 900, conductance: 10, seconds: 1 }, HeatFieldComponent],
      [
        {
          kind: 'wind',
          motor: {
            kind: 'ball',
            speed: 10,
            ramp: 0.1,
            inward: false,
            radius: 2,
            angle: 2 * Math.PI,
          },
          seconds: 1,
        },
        WindMotorComponent,
      ],
      [{ kind: 'wave', medium: 'ground', energy: 1000 }, WaveComponent],
      [{ kind: 'airBlade', arc: [-1, 1, 0, 0, 1, 0.2, 1, 1, 0], tier: 'skill' }, AirWaveComponent],
    ];
    for (const [effect, component] of effects) {
      const entity = createWorldEffect(world, effect, { at: [0, 0, 0], unit: UNIT })!;
      expect(entity.isType('areaEffect')).toBe(true);
      expect(entity.hasComponent(component.componentName)).toBe(true);
    }
  });

  it('blows the leaves a wind reaches along it, while it runs', async () => {
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [
        {
          id: 'leaf',
          halfExtents: [0.04, 0.001, 0.025],
          mass: 0.001,
          air: 'plate',
          material: GLTF_DEFAULT_MATERIAL,
        },
      ],
      props: Array.from({ length: 12 }, (_, i) => ({
        kind: 0,
        position: [(i < 6 ? 1 : 5) * UNIT, 0.02 * UNIT, ((i % 6) - 3) * 0.1 * UNIT] as [
          number,
          number,
          number,
        ],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    await t.run(1);
    const leaves = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    const along = () => t.present(leaves).map((body) => body.translation().x);
    const before = along();
    createWorldEffect(
      world,
      {
        kind: 'wind',
        motor: {
          kind: 'ball',
          speed: 15,
          ramp: 0.1,
          inward: false,
          radius: 2,
          angle: 2 * Math.PI,
        },
        seconds: 0.2,
      },
      { at: [0, 0, 0], unit: UNIT },
    );
    await t.run(1);
    along().forEach((x, i) => {
      if (i < 6) expect(x - before[i]).toBeGreaterThan(0.2 * UNIT);
      else expect(Math.abs(x - before[i])).toBeLessThan(0.01 * UNIT);
    });
  });

  it('blows leaves away from an explosion nobody cast, set off once', async () => {
    const entity = createRigidProps(world, {
      label: 'leaves',
      unit: UNIT,
      kinds: [
        {
          id: 'leaf',
          halfExtents: [0.04, 0.001, 0.025],
          mass: 0.001,
          air: 'plate',
          material: GLTF_DEFAULT_MATERIAL,
        },
      ],
      props: Array.from({ length: 12 }, (_, i) => ({
        kind: 0,
        position: [1.5 * UNIT, 0.02 * UNIT, (i - 6) * 0.2 * UNIT] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
      })),
    });
    await t.run(1);
    const leaves = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    const along = () => t.present(leaves).map((body) => body.translation().x);
    const before = along();
    createWorldEffect(
      world,
      { kind: 'blast', energy: 3000, ground: 0.5 },
      { at: [0, 0, 0], unit: UNIT },
    );
    await t.run(1 / 60);
    expect(world.getEntitiesWithComponents([BlastComponent])).toHaveLength(0);
    expect(world.getEntitiesWithComponents([WaveComponent])).toHaveLength(2);
    await t.run(2);
    along().forEach((x, i) => expect(x - before[i]).toBeGreaterThan(0.2 * UNIT));
    // Each wave goes once it has run its reach
    await t.run(4);
    expect(world.getEntitiesWithComponents([WaveComponent])).toHaveLength(0);
  });
});
