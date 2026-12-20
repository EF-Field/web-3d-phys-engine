import { clipTimeAt } from '@animation/clip/pose';
import type { AnimationClip } from '@animation/clip/types';
import { beforeEach, describe, expect, it } from 'vitest';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import {
  ClipVisibilityComponent,
  type ClipVisibilityComponentProps,
} from '../../../components/rendering/ClipVisibilityComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { ClipVisibilitySystem } from '../ClipVisibilitySystem';

const DURATION = 2;

describe('ClipVisibilitySystem', () => {
  let world: World;
  let graph: AnimGraphComponent;
  let host: Entity;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new ClipVisibilitySystem());
    host = world.createEntity('object');
    graph = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    host.addComponent(graph);
    world.addEntity(host);
  });

  function carried(props: Partial<ClipVisibilityComponentProps>) {
    const entity = world.createEntity('object');
    const render = world.createComponent(MeshRenderComponent, {
      visible: false,
    }) as MeshRenderComponent;
    entity.addComponent(render);
    entity.addComponent(
      world.createComponent(ClipVisibilityComponent, { driver: host.id, ...props }),
    );
    world.addEntity(entity);
    return render;
  }

  async function play(name: string | undefined, elapsed = 0, loop = false, speed = 1) {
    graph.current =
      name === undefined
        ? undefined
        : {
            clip: { name, duration: DURATION } as AnimationClip,
            time: clipTimeAt({ duration: DURATION } as AnimationClip, elapsed * speed, loop),
            elapsed,
            loop,
            speed,
            state: undefined,
          };
    await world.updateRender(1 / 60);
  }

  it('swaps the weapon for the prop from the clip start to its end', async () => {
    const prop = carried({ shownIn: [{ clip: 'Attack' }] });
    const weapon = carried({ visible: true, hiddenIn: [{ clip: 'Attack' }] });
    const drawn = () => [prop.visible, weapon.visible];

    await play(undefined);
    expect(drawn()).toEqual([false, true]);
    await play('Stand');
    expect(drawn()).toEqual([false, true]);
    await play('Attack', 0);
    expect(drawn()).toEqual([true, false]);
    await play('Attack', 1.99);
    expect(drawn()).toEqual([true, false]);
    // Held on its last frame
    await play('Attack', DURATION);
    expect(drawn()).toEqual([false, true]);
    // Sought back into it
    await play('Attack', 1);
    expect(drawn()).toEqual([true, false]);
    await play('Stand');
    expect(drawn()).toEqual([false, true]);
  });

  it('keeps a looping clip running, and ends one at its own speed', async () => {
    const prop = carried({ shownIn: [{ clip: 'Attack' }] });
    await play('Attack', 5 * DURATION, true);
    expect(prop.visible).toBe(true);
    await play('Attack', DURATION / 2, false, 2);
    expect(prop.visible).toBe(false);
  });

  it('shows within a span of the clip, in every loop of it', async () => {
    const prop = carried({ shownIn: [{ clip: 'Attack', start: 0.5, end: 1 }] });
    const seen: boolean[] = [];
    for (const elapsed of [0.4, 0.5, 0.9, 1, DURATION + 0.4, DURATION + 0.6]) {
      await play('Attack', elapsed, true);
      seen.push(prop.visible);
    }
    expect(seen).toEqual([false, true, true, false, false, true]);
  });

  it('leaves an entity hidden by its owner hidden where it is not named', async () => {
    const weapon = carried({ visible: false, hiddenIn: [{ clip: 'Attack' }] });
    await play('Stand');
    expect(weapon.visible).toBe(false);
  });

  it('hides in a clip named both ways', async () => {
    const prop = carried({
      visible: true,
      shownIn: [{ clip: 'Attack' }],
      hiddenIn: [{ clip: 'Attack' }],
    });
    await play('Attack');
    expect(prop.visible).toBe(false);
  });
});
