import { beforeEach, describe, expect, it } from 'vitest';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SpawnedHostComponent } from '../../../components/combat/SpawnedHostComponent';
import { StateSkillsComponent } from '../../../components/combat/StateSkillsComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { World } from '../../../core/ecs/World';
import { StateSkillSystem } from '../StateSkillSystem';
import type { AnimPlayback } from '@animation/graph/program';

describe('StateSkillSystem, a clip played by hand', () => {
  let world: World;
  let anim: AnimGraphComponent;
  let cast: SkillCastComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new StateSkillSystem());
    const character = world.createEntity('object');
    anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    anim.pick = { clip: 'ult', state: undefined, loop: true };
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    const states = world.createComponent(StateSkillsComponent, {
      byState: {},
      byClip: {
        // The skill's animation starts 0.5 s into its timeline, 1 s into the clip, at half speed
        ult: [{ skill: 'ultimate', from: 1, to: 3, offset: 0.5, speed: 0.5 }],
      },
    }) as StateSkillsComponent;
    for (const component of [anim, cast, states]) character.addComponent(component);
    world.addEntity(character);
  });

  const at = async (time: number) => {
    anim.current = { time } as AnimPlayback;
    await world.updateRender(0.016);
    return { skill: cast.skill, elapsed: cast.elapsed, cast: cast.cast };
  };

  it('casts the skill over its stretch of the clip, on the clip clock', async () => {
    expect((await at(0.5)).skill).toBeUndefined();
    expect(await at(1)).toEqual({ skill: 'ultimate', elapsed: 0.5, cast: 1 });
    expect(await at(2)).toEqual({ skill: 'ultimate', elapsed: 2.5, cast: 1 });
    expect((await at(3.2)).skill).toBeUndefined();
  });

  it('casts again when the clip runs back', async () => {
    await at(1.5);
    await at(2.5);
    expect(await at(1.25)).toEqual({ skill: 'ultimate', elapsed: 1, cast: 2 });
  });

  it('casts afresh from where the clip is sought, without what its casts had spawned', async () => {
    const graph = { seeks: 0 };
    anim.graph = graph as unknown as AnimGraphComponent['graph'];
    await at(1.5);
    const source = world.getEntitiesWithComponents([StateSkillsComponent])[0].id;
    const props = { owner: source, tags: [], lifetime: Infinity, unit: 1 };
    for (const of of [source, 'another']) {
      const double = world.createEntity('object');
      double.addComponent(new SpawnedHostComponent({ ...props, source: of }));
      world.addEntity(double);
    }
    graph.seeks++;
    expect(await at(2)).toEqual({ skill: 'ultimate', elapsed: 2.5, cast: 2 });
    const left = world.getEntitiesWithComponents([SpawnedHostComponent]);
    expect(left.map((host) => host.tryGetComponent(SpawnedHostComponent)!.source)).toEqual([
      'another',
    ]);
    expect((await at(2.1)).cast).toBe(2);
  });
});

describe('StateSkillSystem, a state whose cast jumps at its start', () => {
  it('passes over the timeline before the state', async () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    world.addSystem(new StateSkillSystem());
    const character = world.createEntity('object');
    const anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    const machine = { current: 'shot', elapsed: 0.2 };
    anim.graph = { machine } as unknown as AnimGraphComponent['graph'];
    const cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    const states = world.createComponent(StateSkillsComponent, {
      byState: { shot: { skill: 'shot', cast: 'shot', offset: 1.5, jumped: true } },
      byClip: {},
    }) as StateSkillsComponent;
    for (const component of [anim, cast, states]) character.addComponent(component);
    world.addEntity(character);
    await world.updateRender(0.016);
    expect(cast.elapsed).toBeCloseTo(1.7);
    expect(cast.skipped(1)).toBe(true);
    expect(cast.skipped(0)).toBe(false);
  });
});
