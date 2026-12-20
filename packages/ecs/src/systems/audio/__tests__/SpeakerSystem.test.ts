import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoundBank } from '../../../audio/SoundBank';
import type { SoundPosting } from '../../../audio/SoundPlayer';
import { SoundEmitterComponent } from '../../../components/audio/SoundEmitterComponent';
import {
  SpeakerComponent,
  type SpeakerVoices,
  type SpeechRule,
} from '../../../components/audio/SpeakerComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { SpeakerSystem } from '../SpeakerSystem';

const rule = (more: Partial<SpeechRule>): SpeechRule => ({
  priority: 1,
  interrupts: 'always',
  interruptsEqual: false,
  probability: 1,
  cooldown: 0,
  delay: 0,
  ...more,
});

const VOICES: SpeakerVoices = {
  rules: {
    attack: rule({ cooldown: 5 }),
    skill: rule({ priority: 2, delay: 0.2 }),
    never: rule({ probability: 0 }),
    idle: rule({ cooldown: 100, shared: true }),
  },
  triggers: {
    attack: { rule: 'attack', voices: [{ event: 'attack1' }, { event: 'attack2' }] },
    skill: { rule: 'skill', voices: [{ event: 'skill1' }] },
    never: { rule: 'never', voices: [{ event: 'never1' }] },
    idle: { rule: 'idle', voices: [{ event: 'idle1' }] },
  },
};

describe('SpeakerSystem', () => {
  let world: World;
  let entity: Entity;
  let speaker: SpeakerComponent;

  beforeEach(() => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SpeakerSystem());
    entity = world.createEntity('object');
    speaker = world.createComponent<SpeakerComponent, typeof SpeakerComponent>(SpeakerComponent, {
      bank: new SoundBank('test', {}, () => undefined),
      voices: VOICES,
    });
    entity.addComponent(speaker);
    world.addEntity(entity);
  });

  afterEach(() => vi.restoreAllMocks());

  const asked = () => entity.tryGetComponent(SoundEmitterComponent)?.requests ?? [];
  const events = () => asked().map(({ event }) => event);
  // The last line asked for is heard from now on
  const sounds = () => {
    const posting = { done: false, stop: vi.fn() };
    Object.assign(asked().at(-1)!, {
      posted: true,
      posting: posting as unknown as SoundPosting,
    });
    return posting;
  };
  const at = (trigger: string, dt = 0.1) => {
    speaker.cues.push({ trigger, late: 0 });
    return world.updateRender(dt);
  };

  it('says a line of its trigger, not again within its cooldown, nor the same one next', async () => {
    await at('attack');
    sounds().done = true;
    await at('attack');
    expect(events()).toEqual(['attack1']);
    await world.updateRender(6);
    await at('attack');
    expect(events()).toEqual(['attack1', 'attack2']);
  });

  it('waits out the delay, and cuts short what it outranks', async () => {
    await at('attack');
    const posting = sounds();
    await at('skill');
    expect(events()).toEqual(['attack1']);
    await world.updateRender(0.2);
    expect(events()).toEqual(['attack1', 'skill1']);
    expect(posting.stop).toHaveBeenCalledOnce();
    sounds();
    await world.updateRender(6);
    await at('attack');
    expect(events()).toEqual(['attack1', 'skill1']);
  });

  it('leaves a line to its chance, and one it has no voice for unsaid', async () => {
    await at('never');
    await at('unknown');
    expect(events()).toEqual([]);
  });

  it('keeps one cooldown for all where the rule is shared, but for a line settled on', async () => {
    const other = world.createEntity('object');
    const second = world.createComponent<SpeakerComponent, typeof SpeakerComponent>(
      SpeakerComponent,
      { bank: speaker.bank, voices: VOICES },
    );
    other.addComponent(second);
    world.addEntity(other);
    const said = () =>
      (other.tryGetComponent(SoundEmitterComponent)?.requests ?? []).map(({ event }) => event);
    await at('idle');
    expect(events()).toEqual(['idle1']);
    second.cues.push({ trigger: 'idle', late: 0 });
    await world.updateRender(0.1);
    expect(said()).toEqual([]);
    second.cues.push({ trigger: 'idle', line: 'talk2', late: 0 });
    await world.updateRender(0.1);
    expect(said()).toEqual(['talk2']);
  });
});
