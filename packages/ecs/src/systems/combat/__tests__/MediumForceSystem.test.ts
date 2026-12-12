import { beforeEach, describe, expect, it } from 'vitest';
import { MediumForceSourceComponent } from '../../../components/combat/MediumForceSourceComponent';
import { MediumForcesComponent } from '../../../components/physics/MediumForcesComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { MediumForceSystem } from '../MediumForceSystem';

describe('MediumForceSystem', () => {
  let world: World;
  let out: MediumForcesComponent;
  let source: MediumForceSourceComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new MediumForceSystem());
    const scene = world.createEntity('object');
    out = new MediumForcesComponent();
    out.unit = 2;
    scene.addComponent(out);
    world.addEntity(scene);
    const caster = world.createEntity('object');
    source = new MediumForceSourceComponent();
    caster.addComponent(source);
    caster.addComponent(new Transform3DComponent({ position: [4, 0, -2] }));
    world.addEntity(caster);
  });

  it('places the held forces anew every frame, in world units, around the caster', () => {
    const attract = {
      effect: {
        kind: 'attract' as const,
        center: 'caster' as const,
        radius: 5,
        height: 1,
        speed: 2.5,
        above: 0.5,
      },
      dealt: false,
    };
    source.active.push(attract);
    world.updateRender(1 / 60);
    expect(out.active).toEqual([
      { kind: 'attract', center: [4, 1, -2], radius: 10, height: 2, speed: 2.5 },
    ]);
    source.active.length = 0;
    world.updateRender(1 / 60);
    expect(out.active).toHaveLength(0);
  });

  it('deals a kick once, as a column over the center', () => {
    source.active.push({
      effect: {
        kind: 'kick',
        center: 'caster',
        radius: 3,
        height: 2,
        above: 1,
        velocity: [0, -12, 0],
      },
      dealt: false,
    });
    world.updateRender(1 / 60);
    world.updateRender(1 / 60);
    expect(out.kicks).toEqual([
      {
        shape: { kind: 'column', base: [4, 2, -2], radius: 6, height: 4 },
        velocity: [0, -12, 0],
      },
    ]);
    expect(out.active).toHaveLength(0);
  });
});
