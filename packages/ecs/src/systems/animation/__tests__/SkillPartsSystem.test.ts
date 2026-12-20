import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SkillPartsComponent } from '../../../components/rendering/SkillPartsComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { World } from '../../../core/ecs/World';
import { SkillPartsSystem } from '../SkillPartsSystem';

describe('SkillPartsSystem', () => {
  let world: World;
  let render: MeshRenderComponent;
  let cast: SkillCastComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SkillPartsSystem());
    const host = world.createEntity('object');
    render = world.createComponent(MeshRenderComponent, { visible: true }) as MeshRenderComponent;
    host.addComponent(render);
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    host.addComponent(cast);
    // Instance 0 rests hidden and a kick shows it; instance 1 rests shown and the kick hides it
    host.addComponent(
      world.createComponent(SkillPartsComponent, {
        parts: [
          { instances: [0], shown: false },
          { instances: [1], shown: true },
        ],
        bySkill: new Map([
          [
            'kick',
            [
              { start: 0, end: 1, part: 0, show: true, linger: 0.4 },
              { start: 0.5, end: 1, part: 1, show: false, linger: 0 },
            ],
          ],
        ]),
      }),
    );
    world.addEntity(host);
  });

  const instances = () => [0, 1].map((i) => render.isInstanceVisible(i));

  it('draws each group as it rests between casts', async () => {
    await world.updateRender(1 / 60);
    expect(instances()).toEqual([false, true]);
  });

  it('switches a group inside its window of the running cast', async () => {
    cast.begin('kick');
    await world.updateRender(1 / 60);
    expect(instances()).toEqual([true, true]);
    cast.elapsed = 0.6;
    await world.updateRender(1 / 60);
    expect(instances()).toEqual([true, false]);
  });

  it('keeps a switch for the seconds it lingers once the cast is over', async () => {
    cast.begin('kick');
    await world.updateRender(1 / 60);
    cast.end('interrupted');
    await world.updateRender(0.3);
    expect(instances()).toEqual([true, true]);
    await world.updateRender(0.3);
    expect(instances()).toEqual([true, true]);
    await world.updateRender(0.3);
    expect(instances()).toEqual([false, true]);
  });
});
