import { beforeEach, describe, expect, it } from 'vitest';
import { FieldWellViewComponent } from '../../../components/physics/FieldWellViewComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { PropActionsComponent } from '../../../components/physics/PropActionsComponent';
import { hideDebugView, showDebugView } from '../bundle';

describe('FieldWellViewSystem', () => {
  let world: World;
  let actions: PropActionsComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    const scene = world.createEntity('other');
    actions = new PropActionsComponent();
    scene.addComponent(actions);
    world.addEntity(scene);
  });

  const update = () => world.systems.get('FieldWellViewSystem')?.update(1 / 60, 'render');
  const drawn = (part: 'well' | 'calm') =>
    world
      .getEntitiesWithComponents([FieldWellViewComponent])
      .filter(
        (entity) =>
          entity.getComponent<FieldWellViewComponent>(FieldWellViewComponent.componentName).part ===
          part,
      )
      .map(
        (entity) =>
          entity.getComponent<Transform3DComponent>(Transform3DComponent.componentName)
            .parentMatrix!,
      );
  const attract = (...xs: number[]) => {
    actions.actions.holds.length = 0;
    for (const x of xs) {
      actions.actions.holds.push({
        region: { kind: 'sphere', center: [x, 2, 0], radius: 3 },
        law: { kind: 'radial', strength: -40, core: 0.25 },
        at: [x, 2, 0],
        damping: 2,
      });
    }
  };

  it('marks the one well two overlapping attractors share, and the calm about it along the line between them', () => {
    showDebugView(world, 'fieldWells');
    attract(-1, 1);
    update();
    const [well] = drawn('well');
    expect(drawn('well')).toHaveLength(1);
    expect(well[12]).toBeCloseTo(0, 6);
    expect(well[13]).toBeCloseTo(2 - Math.tan(Math.asin(9.81 / 80)), 3);
    const [calm] = drawn('calm');
    const lengths = [0, 1, 2].map((k) => Math.hypot(calm[k * 4], calm[k * 4 + 1], calm[k * 4 + 2]));
    const longest = lengths.indexOf(Math.max(...lengths));
    expect(Math.abs(calm[longest * 4]) / lengths[longest]).toBeCloseTo(1, 6);
    expect(lengths[longest]).toBeGreaterThan(0.5);
  });

  it('follows the fields as they come and go, and takes what it drew with it', () => {
    showDebugView(world, 'fieldWells');
    attract(-8, 8);
    update();
    expect(drawn('well')).toHaveLength(2);
    attract(-8);
    update();
    expect(drawn('well')).toHaveLength(1);
    expect(drawn('calm')).toHaveLength(1);
    attract();
    update();
    expect(drawn('well')).toHaveLength(0);
    attract(0);
    update();
    hideDebugView(world, 'fieldWells');
    expect(world.getEntitiesWithComponents([FieldWellViewComponent])).toHaveLength(0);
  });
});
