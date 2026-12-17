import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { beforeEach, describe, expect, it } from 'vitest';
import { PropLauncherComponent } from '../../../components/physics/PropLauncherComponent';
import { PlayerControlComponent } from '../../../components/movement/PlayerControlComponent';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { ActiveCameraTag } from '../../../components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '../../../components/rendering/camera/Camera3DComponent';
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
  let character: Entity;
  let launcher: PropLauncherComponent;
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
          // A tenth the air's density: what the launcher throws weighs what the launcher says
          mass: 0.001,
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
    character = world.createEntity('object');
    character.addComponent(new PlayerControlComponent());
    character.addComponent(
      world.createComponent(Transform3DComponent, { position: [6, 0, 0], rotation: [0, 0, 0] }),
    );
    world.addEntity(character);
    launcher = createPropLauncher(world, [0, 1.5, 0], 0.1, {
      field: cubes.id,
      kind: 0,
      rate: 2,
      speed: 6,
      spread: 0,
      size: [1, 1],
      mass: 1,
      seed: 1,
    }).getComponent<PropLauncherComponent>(PropLauncherComponent.componentName);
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

  it('throws at what the camera looks at with no character under control', async () => {
    const { world } = t;
    world.removeEntity(character);
    await t.run(1);
    expect(live()).toHaveLength(0);
    const camera = world.createEntity('object');
    const view = world.createComponent(Camera3DComponent, {}) as Camera3DComponent;
    view.setTarget([0, 0, 6]);
    camera.addComponent(view);
    camera.addComponent(world.createComponent(ActiveCameraTag, {}));
    world.addEntity(camera);
    for (let i = 0; i < 60 && live().length === 0; i++) await t.run(1 / 60);
    await t.run(1 - 2 / 60);
    const at = t.bodies(field)[live()[0]]!.translation();
    expect(at.z).toBeGreaterThan(5.3);
    expect(at.z).toBeLessThan(6.1);
    expect(Math.abs(at.x)).toBeLessThan(0.1);
  });

  it('throws one too light to get there all the same, falling short', async () => {
    launcher.mass = 0.001;
    await t.run(2);
    expect(live().length).toBeGreaterThan(1);
    expect(t.bodies(field)[live()[0]]!.translation().x).toBeLessThan(3);
  });

  it('a blade through one in flight knocks it away', async () => {
    launcher.mass = 0.1;
    for (let i = 0; i < 60 && live().length === 0; i++) await t.run(1 / 60);
    await t.run(0.5);
    const body = t.bodies(field)[live()[0]]!;
    const { x, y } = body.translation();
    expect(body.linvel().x).toBeGreaterThan(3);
    // A blade across its way, swung back at where it came from at 30 m/s
    const reach = 30 / 60;
    t.actions.dealt.push({
      kind: 'sweep',
      strike: 1,
      mass: 10,
      tier: 'attack',
      before: [x + reach / 2, y, -0.5, x + reach / 2, y, 0.5],
      from: [x - reach / 2, y, -0.5],
      to: [x - reach / 2, y, 0.5],
      radius: 0.01,
      dt: 1 / 60,
      serial: ++t.actions.serial,
    });
    await t.run(3 / 60);
    expect(body.linvel().x).toBeLessThan(-10);
  });

  it('throws the oldest again once all are out', async () => {
    await t.run(3);
    expect(live()).toHaveLength(CAPACITY);
  });
});
