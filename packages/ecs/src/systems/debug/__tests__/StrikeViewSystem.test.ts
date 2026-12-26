import { beforeEach, describe, expect, it } from 'vitest';
import { CastEffectsComponent } from '../../../components/combat/CastEffectsComponent';
import { Mesh3DComponent } from '../../../components/physics/mesh/Mesh3DComponent';
import { StrikeTraceComponent } from '../../../components/physics/StrikeTraceComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { PropActionsComponent } from '../../../components/physics/PropActionsComponent';
import { hideDebugView, showDebugView } from '../bundle';
import type { StrikeViewOptions } from '../StrikeViewSystem';

describe('StrikeViewSystem', () => {
  let world: World;
  let options: StrikeViewOptions;
  let actions: PropActionsComponent;
  let casts: CastEffectsComponent;
  const dt = 1 / 60;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    options = { hidden: new Set(), fade: 3 };
    const scene = world.createEntity('other');
    actions = new PropActionsComponent();
    scene.addComponent(actions);
    world.addEntity(scene);
    const host = world.createEntity('object');
    casts = new CastEffectsComponent();
    host.addComponent(casts);
    host.addComponent(new Transform3DComponent({ position: [2, 0, 0] }));
    world.addEntity(host);
  });

  const show = () => showDebugView(world, 'strikeView', options);
  const update = (seconds: number) =>
    world.systems.get('StrikeViewSystem')?.update(seconds, 'render');
  const traces = () =>
    world
      .getEntitiesWithComponents([StrikeTraceComponent])
      .map((entity) =>
        entity.getComponent<StrikeTraceComponent>(StrikeTraceComponent.componentName),
      );
  const sweep = () =>
    actions.actions.sweeps.push({
      strike: 1,
      mass: 1,
      tier: 'attack',
      before: [0, 1, 0, 0, 2, 0],
      from: [0.1, 1, 0],
      to: [0.1, 2, 0],
      radius: 0.05,
      dt,
    });

  it('leaves a swept slab where the blade went, fading out over its time', () => {
    show();
    options.fade = 1;
    sweep();
    update(dt);
    expect(traces().map((trace) => trace.volume?.kind)).toEqual(['slab']);
    actions.actions.sweeps.length = 0;
    update(0.5);
    expect(traces()).toHaveLength(1);
    update(0.6);
    expect(traces()).toHaveLength(0);
  });

  it('draws a strike’s sweep frame after frame as one trail, fading once it stops', () => {
    show();
    options.fade = 1;
    for (let i = 0; i < 10; i++) {
      sweep();
      update(dt);
      actions.actions.sweeps.length = 0;
    }
    expect(traces()).toHaveLength(1);
    const trail = world.getEntitiesWithComponents([StrikeTraceComponent])[0];
    const mesh = trail.getComponent<Mesh3DComponent>(Mesh3DComponent.componentName).descriptor;
    expect(mesh.type === 'mesh' && mesh.vertices.length).toBe(10 * 24);
    update(0.9);
    expect(traces()).toHaveLength(1);
    update(0.2);
    expect(traces()).toHaveLength(0);
  });

  it('runs only while added, and takes away all it drew once removed', () => {
    sweep();
    expect(world.systems.has('StrikeViewSystem')).toBe(false);
    show();
    update(dt);
    expect(traces()).toHaveLength(1);
    hideDebugView(world, 'strikeView');
    expect(world.systems.has('StrikeViewSystem')).toBe(false);
    expect(traces()).toHaveLength(0);
  });

  it('draws no category hidden, and takes away what it drew of one once hidden', () => {
    show();
    options.hidden.add('sweep');
    sweep();
    update(dt);
    expect(traces()).toHaveLength(0);
    options.hidden.delete('sweep');
    update(dt);
    expect(traces()).toHaveLength(1);
    options.hidden.add('sweep');
    update(dt);
    expect(traces()).toHaveLength(0);
  });

  it("places a move's hit area on its caster once, as it opens", () => {
    show();
    casts.active.push({
      effect: {
        kind: 'hitArea',
        shapes: [
          { known: true, offset: [0, 1, 1], rotation: [0, 0, 0, 1], shape: 'box', size: [2, 2, 3] },
        ],
      },
      seconds: Infinity,
      dealt: false,
    });
    update(dt);
    update(dt);
    const drawn = traces();
    expect(drawn).toHaveLength(1);
    expect(drawn[0].volume).toMatchObject({ kind: 'box', center: [2, 1, 1], size: [2, 2, 3] });
  });
});
