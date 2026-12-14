import { beforeEach, describe, expect, it } from 'vitest';
import { ForceFieldViewComponent } from '../../../components/physics/ForceFieldViewComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { createForceFieldEntity } from '../../../entities/areaEffects/forceField';
import { hideDebugView, showDebugView } from '../bundle';

describe('ForceFieldViewSystem', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
  });

  const update = () => world.systems.get('ForceFieldViewSystem')?.update(1 / 60, 'render');
  const stars = () =>
    world
      .getEntitiesWithComponents([ForceFieldViewComponent])
      .filter(
        (entity) =>
          entity.getComponent<ForceFieldViewComponent>(ForceFieldViewComponent.componentName)
            .part === 'source',
      )
      .map((entity) => [
        ...entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName).position,
      ]);
  const attractor = (x: number) =>
    createForceFieldEntity(world, {
      at: [x, 2, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 3 },
      law: { kind: 'radial', strength: -40, core: 0.25 },
      damping: 2,
    });

  it('draws a star on every radial source, wherever it moves, and none on a uniform field', () => {
    showDebugView(world, 'forceFields');
    const first = attractor(-1);
    attractor(1);
    createForceFieldEntity(world, {
      at: [5, 0, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 3 },
      law: { kind: 'uniform', acceleration: [0, 5, 0] },
      damping: 0,
    });
    update();
    expect(
      stars()
        .map((at) => at[0])
        .sort(),
    ).toEqual([-1, 1]);
    first
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .setPosition([-3, 2, 0]);
    update();
    expect(
      stars()
        .map((at) => at[0])
        .sort(),
    ).toEqual([-3, 1]);
  });

  it('rings the reach of a law that falls off and shells where it beats gravity', () => {
    showDebugView(world, 'forceFields');
    createForceFieldEntity(world, {
      at: [0, 2, 0],
      region: { kind: 'sphere', center: [0, 0, 0], radius: 30 },
      law: { kind: 'radial', strength: -360, core: 0.5, falloff: 'inverseSquare' },
      damping: 2,
    });
    update();
    const sizes = (part: string) =>
      world
        .getEntitiesWithComponents([ForceFieldViewComponent])
        .filter(
          (entity) =>
            entity.getComponent<ForceFieldViewComponent>(ForceFieldViewComponent.componentName)
              .part === part,
        )
        .map(
          (entity) =>
            entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName).scale[0],
        );
    expect(sizes('reach')).toEqual([30]);
    expect(sizes('hold')[0]).toBeCloseTo(0.5 * Math.sqrt(360 / 9.81), 3);
  });

  it('follows the fields as they go, and takes what it drew with it', () => {
    showDebugView(world, 'forceFields');
    const first = attractor(-1);
    attractor(1);
    update();
    expect(stars()).toHaveLength(2);
    world.removeEntity(first);
    update();
    expect(stars()).toHaveLength(1);
    hideDebugView(world, 'forceFields');
    expect(stars()).toHaveLength(0);
  });
});
