import { describe, expect, it } from 'vitest';
import { CastEffectsComponent } from '../../../components/combat/CastEffectsComponent';
import { PropActionsComponent } from '../../../components/physics/PropActionsComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { WakeEmitterComponent } from '../../../components/physics/WakeEmitterComponent';
import { World } from '../../../core/ecs/World';
import { PropActionSystem } from '../PropActionSystem';

describe('PropActionSystem wakes', () => {
  it('stirs the air with a weapon only while its wielder sweeps', async () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const system = new PropActionSystem();
    world.addSystem(system);
    await world.initSystems();
    const { actions } = world.single(PropActionsComponent)!;
    const wielder = world.createEntity('object');
    const strikes = new CastEffectsComponent();
    wielder.addComponent(strikes);
    world.addEntity(wielder);
    const weapon = world.createEntity('object');
    const at = new Transform3DComponent({ position: [0, 1, 0] });
    weapon.addComponent(at);
    weapon.addComponent(
      new WakeEmitterComponent({
        striker: wielder.id,
        points: [{ local: [0, 0, 0], radius: 0.5 }],
      }),
    );
    world.addEntity(weapon);
    const step = (x: number) => {
      at.setPosition([x, 1, 0]);
      world.updateRender(1 / 60);
    };
    step(0);
    step(0.05);
    expect(actions.sources).toHaveLength(0);
    strikes.active.push({
      effect: { kind: 'sweep', tier: 'attack', share: 0 },
      seconds: Infinity,
      dealt: false,
    });
    step(0.1);
    step(0.15);
    expect(actions.sources).toHaveLength(1);
    expect(actions.sources[0].velocity[0]).toBeCloseTo(3, 5);
  });
});
