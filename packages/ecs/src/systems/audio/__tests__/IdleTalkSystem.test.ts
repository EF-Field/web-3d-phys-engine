import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoundBank } from '../../../audio/SoundBank';
import { type IdleTalk, IdleTalkComponent } from '../../../components/audio/IdleTalkComponent';
import { SpeakerComponent } from '../../../components/audio/SpeakerComponent';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { World } from '../../../core/ecs/World';
import { IdleTalkSystem } from '../IdleTalkSystem';

const TALK: IdleTalk = {
  cooldown: 1000,
  lines: [
    { speaker: 'one', event: 'talk1' },
    { speaker: 'two', event: 'talk2' },
  ],
};

describe('IdleTalkSystem', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new IdleTalkSystem());
  });

  afterEach(() => vi.restoreAllMocks());

  const stand = (name: string, talks: readonly IdleTalk[] = []) => {
    const entity = world.createEntity('object');
    const place = world.createComponent<Transform3DComponent, typeof Transform3DComponent>(
      Transform3DComponent,
      { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    );
    const speaker = world.createComponent<SpeakerComponent, typeof SpeakerComponent>(
      SpeakerComponent,
      {
        bank: new SoundBank('test', {}, () => undefined),
        voices: { rules: {}, triggers: {} },
      },
    );
    entity.addComponent(place);
    entity.addComponent(speaker);
    entity.addComponent(
      world.createComponent(IdleTalkComponent, {
        name,
        trigger: 'idle',
        after: 40,
        pause: 5,
        chances: { alone: 4, talk: 1 },
        talks,
      }),
    );
    world.addEntity(entity);
    return {
      place,
      speaker,
      said: () => speaker.cues.splice(0).map((cue) => cue.line ?? cue.trigger),
    };
  };
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) await world.updateRender(1);
  };

  it('speaks up once nothing has been asked of anyone for long enough, by turns', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const one = stand('one');
    const two = stand('two');
    await pass(30);
    one.place.position[0] = 1;
    await pass(39);
    expect([...one.said(), ...two.said()]).toEqual([]);
    await pass(2);
    expect([one.said(), two.said()]).toEqual([['idle'], []]);
    await pass(41);
    expect([one.said(), two.said()]).toEqual([[], ['idle']]);
  });

  it('has a talk where all of it are there, line after line', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    const one = stand('one', [TALK]);
    const two = stand('two');
    await pass(41);
    expect([one.said(), two.said()]).toEqual([['talk1'], []]);
    await pass(1);
    expect([one.said(), two.said()]).toEqual([[], ['talk2']]);
  });

  it('breaks the talk off when one of them is moved', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.9);
    const one = stand('one', [TALK]);
    const two = stand('two');
    await pass(41);
    expect(one.said()).toEqual(['talk1']);
    two.place.position[0] = 1;
    await pass(3);
    expect(two.said()).toEqual([]);
  });
});
