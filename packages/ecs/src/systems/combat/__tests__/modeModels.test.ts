import { beforeEach, describe, expect, it } from 'vitest';
import type { AnimPlayback } from '@animation/graph/program';
import { StateSkillsComponent } from '../../../components/combat/StateSkillsComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { ModeModelsComponent } from '../../../components/rendering/ModeModelsComponent';
import { VisibilityParentComponent } from '../../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { drawMode, stepShownMode } from '../modeModels';
import { entityTimeScale } from '../TimeDilationSystem';

// A character whose ultimate, 1 s into its clip, opens a mode 2 s in drawing it with another model
describe('mode models', () => {
  let world: World;
  let character: Entity;
  let model: Entity;
  let anim: AnimGraphComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    model = world.createEntity('object');
    model.addComponent(new MeshRenderComponent({ visible: false }));
    world.addEntity(model);
    character = world.createEntity('object');
    anim = new AnimGraphComponent();
    anim.pick = { clip: 'ult', state: undefined, loop: true };
    character.addComponent(
      new StateSkillsComponent({
        byState: {},
        byClip: { ult: [{ skill: 'ult', from: 1, to: 3.5, offset: 0, speed: 1 }] },
      }),
    );
    character.addComponent(anim);
    character.addComponent(new MeshRenderComponent({ visible: true }));
    character.addComponent(
      new ModeModelsComponent({
        models: [{ mode: 'm', entity: model.id }],
        body: [0],
        openings: new Map([['ult', [{ mode: 'm', at: 2 }]]]),
      }),
    );
    world.addEntity(character);
  });

  const drawn = () => model.tryGetComponent(MeshRenderComponent)!.visible;
  const at = (time: number) => {
    anim.current = { time } as AnimPlayback;
    stepShownMode(world, character);
    return drawn();
  };

  it('draws a clip played by hand with the mode its skill has opened by the clip’s time', () => {
    expect(at(2.9)).toBe(false);
    expect(at(3)).toBe(true);
    // The clip plays on past the skill's part, is sought back, and straight past it again
    expect(at(5)).toBe(true);
    expect(at(0.5)).toBe(false);
    expect(at(5)).toBe(true);
    anim.pick = { clip: 'idle', state: undefined, loop: true };
    expect(at(5)).toBe(false);
  });

  it('keeps the model while either a mode of the character’s or a clip draws it', () => {
    const undraw = drawMode(world, character, 'm')!;
    expect(at(4)).toBe(true);
    anim.pick = undefined;
    expect(at(4)).toBe(true);
    undraw();
    expect(drawn()).toBe(false);
  });

  it('holds what hangs on the character while its clip is paused', () => {
    model.addComponent(new VisibilityParentComponent({ parent: character.id }));
    anim.speed = 0.5;
    expect(entityTimeScale(world, model)).toBe(0.5);
    anim.playing = false;
    expect(entityTimeScale(world, model)).toBe(0);
    expect(entityTimeScale(world, character)).toBe(1);
    anim.pick = undefined;
    expect(entityTimeScale(world, model)).toBe(1);
  });
});
