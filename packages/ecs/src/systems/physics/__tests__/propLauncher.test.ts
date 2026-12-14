import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { beforeEach, describe, expect, it } from 'vitest';
import { PlayerControlComponent } from '../../../components/movement/PlayerControlComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { createPropLauncher } from '../../../entities/propLauncher';
import { createRigidProps } from '../../../entities/rigidProps';
import { PropLauncherSystem } from '../PropLauncherSystem';
import { type PropTestWorld, propTestWorld } from './propTestWorld';

const CAPACITY = 3;

describe('a prop launcher', () => {
  let t: PropTestWorld;
  let cubes: Entity;
  let field: RigidPropsComponent;
  const live = () => field.props.flatMap((prop, i) => (prop.dormant ? [] : [i]));

  beforeEach(async () => {
    t = await propTestWorld([new PropLauncherSystem()]);
    const world = t.world;
    cubes = createRigidProps(world, {
      label: 'cubes',
      unit: 1,
      kinds: [
        {
          id: 'cube',
          halfExtents: [0.1, 0.1, 0.1],
          mass: 1,
          air: 'body',
          material: GLTF_DEFAULT_MATERIAL,
        },
      ],
      props: Array.from({ length: CAPACITY }, () => ({
        kind: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        dormant: true,
      })),
    });
    field = cubes.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    const character = world.createEntity('object');
    character.addComponent(new PlayerControlComponent());
    character.addComponent(
      world.createComponent(Transform3DComponent, { position: [6, 0, 0], rotation: [0, 0, 0] }),
    );
    world.addEntity(character);
    createPropLauncher(world, [0, 1.5, 0], 0.1, {
      field: cubes.id,
      kind: 0,
      rate: 2,
      speed: 6,
      spread: 0,
      size: [1, 1],
      seed: 1,
    });
  });

  it('throws its field’s cubes to land at the character', async () => {
    // The first is thrown once half a second is owed
    for (let i = 0; i < 60 && live().length === 0; i++) await t.run(1 / 60);
    expect(live()).toHaveLength(1);
    // A second in flight (6 m at 6 m/s), less a frame: it is coming down by the character
    await t.run(1 - 2 / 60);
    const at = t.bodies(field)[live()[0]]!.translation();
    expect(at.x).toBeGreaterThan(5.3);
    expect(at.x).toBeLessThan(6.1);
    expect(at.y).toBeLessThan(0.6);
    expect(Math.abs(at.z)).toBeLessThan(0.1);
  });

  it('throws the oldest again once all are out', async () => {
    await t.run(3);
    expect(live()).toHaveLength(CAPACITY);
  });
});
