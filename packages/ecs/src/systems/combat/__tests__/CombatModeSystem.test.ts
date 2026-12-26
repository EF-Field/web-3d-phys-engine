import { beforeEach, describe, expect, it } from 'vitest';
import { AttackComboComponent } from '../../../components/combat/AttackComboComponent';
import {
  type CastEffect,
  CastEffectsComponent,
} from '../../../components/combat/CastEffectsComponent';
import { JUMP_PARAM, KEY_CAST_PARAMS } from '@animation/locomotion/graph';
import type { AnimGraphInstance } from '@animation/graph/program';
import {
  type CombatHook,
  type CombatModeDef,
  CombatStatesComponent,
} from '../../../components/combat/CombatStatesComponent';
import { SkillCastComponent } from '../../../components/combat/SkillCastComponent';
import { SkillSlotsComponent } from '../../../components/combat/SkillSlotsComponent';
import { MoveIntentComponent } from '../../../components/movement/MoveIntentComponent';
import { AnimGraphComponent } from '../../../components/rendering/AnimGraphComponent';
import { World } from '../../../core/ecs/World';
import { CombatModeSystem } from '../CombatModeSystem';
import { stepCombatStates } from '../combatStates';

// A character whose ultimate maps its ultimate key to a finisher for 5 s, whose finisher maps
// it back for good, whose skill key's end skill (nothing to play) jumps the ultimate forward,
// and whose ultimate opens a mode mapping the skill key
describe('CombatModeSystem', () => {
  let world: World;
  let slots: SkillSlotsComponent;
  let cast: SkillCastComponent;
  let intent: MoveIntentComponent;
  let params: Map<string, number | boolean>;
  let graphState: string;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new CombatModeSystem());
    const character = world.createEntity('object');
    slots = world.createComponent(SkillSlotsComponent, {
      base: { skill: 'sk', ultimate: 'ult' },
      keys: { skill: ['sk', 'sk_mode'], ultimate: ['ult', 'ult2'] },
      signals: new Map([['ult', [{ on: 'sk_end', start: 1, end: 3, jump: 1 }]]]),
    }) as SkillSlotsComponent;
    const states = world.createComponent(CombatStatesComponent, {
      modes: [{ id: 'm', layer: '0', keys: { skill: 'sk_mode' } }],
      hooks: [
        {
          on: { kind: 'enter', state: 'cast', id: 'ult' },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 2 } },
        },
        {
          on: { kind: 'enter', state: 'cast', id: 'ult' },
          action: {
            kind: 'changeKey',
            change: { key: 'ultimate', skill: 'ult2', lifetime: { kind: 'seconds', seconds: 5 } },
          },
        },
        {
          on: { kind: 'marker', skill: 'ult', at: 1 },
          action: {
            kind: 'changeKey',
            change: { key: 'skill', skill: 'sk_end', lifetime: { kind: 'window', until: 3 } },
          },
        },
        {
          on: { kind: 'marker', skill: 'ult2', at: 0.5 },
          action: {
            kind: 'changeKey',
            change: { key: 'ultimate', skill: 'ult', lifetime: { kind: 'permanent' } },
          },
        },
      ],
    }) as CombatStatesComponent;
    cast = world.createComponent(SkillCastComponent, {}) as SkillCastComponent;
    intent = world.createComponent(MoveIntentComponent, {}) as MoveIntentComponent;
    const anim = world.createComponent(AnimGraphComponent, {}) as AnimGraphComponent;
    params = new Map();
    graphState = 'idle';
    anim.graph = {
      set: (name: string, value: number | boolean) => params.set(name, value),
      get state() {
        return graphState;
      },
    } as unknown as AnimGraphInstance;
    for (const component of [slots, states, cast, intent, anim]) {
      character.addComponent(component);
    }
    world.addEntity(character);
  });

  // Replaces the character's modes and hooks
  const replace = (modes: readonly CombatModeDef[], hooks: readonly CombatHook[]) => {
    const [character] = world.getEntitiesWithComponents([CombatStatesComponent]);
    character.removeComponent(CombatStatesComponent.componentName);
    const states = new CombatStatesComponent({ modes, hooks });
    character.addComponent(states);
    return states;
  };

  const frame = async (seconds = 0.1) => {
    if (cast.skill !== undefined) cast.elapsed += seconds;
    // The states run once the cast is reported; the next frame's keys are told by them
    for (const entity of world.getEntitiesWithComponents([CombatStatesComponent])) {
      stepCombatStates(world, entity, seconds);
    }
    await world.updateRender(seconds);
    return {
      skill: params.get(KEY_CAST_PARAMS.skill),
      ultimate: params.get(KEY_CAST_PARAMS.ultimate),
      jump: params.get(JUMP_PARAM),
    };
  };

  it('casts each key’s own skill when nothing changes it', async () => {
    expect(await frame()).toEqual({ skill: 0, ultimate: 0, jump: 0 });
  });

  it('opens the mode the cast opens and makes its changes as its timeline reaches them', async () => {
    cast.begin('ult');
    graphState = 'ult';
    // The mode maps the skill key; the ultimate key casts the finisher
    expect(await frame()).toMatchObject({ skill: 1, ultimate: 1 });
    // The end skill has nothing to play: a signal, the key casting nothing
    expect((await frame(1)).skill).toBe(-1);
    intent.skill = true;
    expect((await frame()).jump).toBe(1);
    expect(intent.skill).toBe(false);
    // The jump is asked until the graph leaves the state it was asked in
    expect((await frame()).jump).toBe(1);
    graphState = 'ult_3@jump';
    expect((await frame()).jump).toBe(0);
  });

  it('ends a change with its window or the cast, the mode and the seconds with their time', async () => {
    cast.begin('ult');
    await frame(1.5);
    cast.end();
    // The window change ended with the cast, but the mode is still on
    expect(await frame(0.1)).toMatchObject({ skill: 1, ultimate: 1 });
    expect((await frame(2)).skill).toBe(0);
    expect((await frame(3)).ultimate).toBe(0);
  });

  it('keeps a change for good', async () => {
    cast.begin('ult');
    await frame();
    cast.begin('ult2');
    await frame(0.6);
    cast.end();
    expect(slots.base.ultimate).toBe('ult');
    expect((await frame(10)).ultimate).toBe(0);
  });

  it('opens an endless mode where a timeline reaches it, and closes it where another does', async () => {
    replace(
      [{ id: 'm', layer: '0', keys: { skill: 'sk_mode' } }],
      [
        {
          on: { kind: 'marker', skill: 'sk', at: 0.5 },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'endless' } },
        },
        {
          on: { kind: 'marker', skill: 'ult2', at: 0.2 },
          action: { kind: 'closeMode', mode: 'm' },
        },
      ],
    );
    cast.begin('sk');
    expect((await frame(0.3)).skill).toBe(0);
    expect((await frame(0.3)).skill).toBe(1);
    cast.end();
    expect((await frame(100)).skill).toBe(1);
    cast.begin('ult2');
    expect((await frame(0.1)).skill).toBe(1);
    expect((await frame(0.2)).skill).toBe(0);
  });

  it('raises a mode’s own locomotion while it is on, and takes no jump then', async () => {
    replace(
      [{ id: 'm', layer: '0', locomotion: 'mode:m' }],
      [
        {
          on: { kind: 'enter', state: 'cast', id: 'ult' },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 2 } },
        },
      ],
    );
    intent.jump = true;
    await frame();
    expect(params.get('mode:m')).toBeUndefined();
    expect(intent.jump).toBe(true);
    cast.begin('ult');
    intent.jump = true;
    await frame();
    expect(params.get('mode:m')).toBe(true);
    expect(intent.jump).toBe(false);
    cast.end();
    await frame(3);
    expect(params.get('mode:m')).toBe(false);
  });

  it('closes a mode on the signal its cause put on the key, and leaves the key alone for another', async () => {
    const opens = (skill: string): CombatHook => ({
      on: { kind: 'enter', state: 'cast', id: skill },
      action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 9 } },
    });
    const states = replace(
      [{ id: 'm', layer: '0', keys: { skill: 'sk_mode' } }],
      [
        opens('ult'),
        opens('sk'),
        {
          on: { kind: 'enter', state: 'mode', id: 'm', cause: 'ult' },
          action: {
            kind: 'changeKey',
            change: { key: 'ultimate', skill: 'out', lifetime: { kind: 'owner' } },
          },
        },
        { on: { kind: 'signal', skill: 'out' }, action: { kind: 'closeMode', mode: 'm' } },
      ],
    );
    cast.begin('sk');
    expect(await frame()).toMatchObject({ skill: 1, ultimate: 0 });
    cast.begin('ult');
    expect(await frame()).toMatchObject({ skill: 1, ultimate: -1 });
    cast.end();
    intent.ultimate = true;
    await frame();
    // The press is taken: it casts nothing, and the next one is the ultimate's again
    expect(intent.ultimate).toBe(false);
    expect(states.states).toEqual([]);
    expect(await frame()).toMatchObject({ skill: 0, ultimate: 0 });
  });

  it('asks no jump for a signal outside the window that listens for it', async () => {
    cast.begin('ult');
    await frame();
    intent.skill = true;
    // The end skill is not on the key yet: the key casts the mode's skill
    expect(await frame()).toMatchObject({ skill: 1, jump: 0 });
  });

  it('runs a state’s exit hooks for the way it ended', async () => {
    const states = replace(
      [
        { id: 'done', layer: 'a' },
        { id: 'cut', layer: 'b' },
      ],
      [
        {
          on: { kind: 'exit', state: 'cast', id: 'sk', reason: 'completed' },
          action: { kind: 'openMode', mode: 'done', lifetime: { kind: 'endless' } },
        },
        {
          on: { kind: 'exit', state: 'cast', id: 'sk', reason: 'interrupted' },
          action: { kind: 'openMode', mode: 'cut', lifetime: { kind: 'endless' } },
        },
      ],
    );
    const on = () => states.on('mode').map((state) => state.id);
    cast.begin('sk');
    await frame();
    cast.end('completed');
    await frame();
    expect(on()).toEqual(['done']);
    cast.begin('sk');
    await frame();
    // Another cast begun over it cuts it short
    cast.begin('ult2');
    await frame();
    expect(on()).toEqual(['done', 'cut']);
  });

  it('ends a state with the one whose event opened it, however that one ends', async () => {
    const states = replace(
      [{ id: 'm', layer: '0', keys: { skill: 'sk_mode' } }],
      [
        {
          on: { kind: 'marker', skill: 'ult', at: 0.5 },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'owner' } },
        },
      ],
    );
    cast.begin('ult');
    expect((await frame(0.6)).skill).toBe(1);
    cast.begin('sk');
    expect((await frame()).skill).toBe(0);
    expect(states.on('mode')).toEqual([]);
  });

  it('undoes what its states did when the character leaves combat', async () => {
    const [character] = world.getEntitiesWithComponents([CombatStatesComponent]);
    cast.begin('ult');
    expect(await frame()).toMatchObject({ skill: 1, ultimate: 1 });
    character.getComponent<CombatStatesComponent>(CombatStatesComponent.componentName).unload();
    expect(slots.skillFor('skill')).toBe('sk');
    expect(slots.skillFor('ultimate')).toBe('ult');
  });

  it('starts the combo with the mode’s attack, and ends the chain through its attacks with it', async () => {
    const [character] = world.getEntitiesWithComponents([CombatStatesComponent]);
    const window = { start: 0, end: 10 };
    const combo = new AttackComboComponent({
      param: 'combo',
      openParam: 'open',
      segments: [
        { skill: 'a1', states: ['a1'], chains: [{ ...window, next: 0 }], exclusive: 0, allows: [] },
        { skill: 'u1', states: ['u1'], chains: [{ ...window, next: 2 }], exclusive: 0, allows: [] },
        { skill: 'u2', states: ['u2'], chains: [{ ...window, next: 1 }], exclusive: 0, allows: [] },
      ],
    });
    character.addComponent(combo);
    replace(
      [{ id: 'm', layer: '0', attack: 'u1' }],
      [
        {
          on: { kind: 'enter', state: 'cast', id: 'ult' },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 1 } },
        },
      ],
    );
    cast.begin('ult');
    await frame();
    expect(combo.next).toBe(1);
    combo.begin(2);
    expect(combo.next).toBe(1);
    await frame(1);
    // The mode is over mid-chain: the next attack starts the normal combo
    expect(combo.next).toBe(0);
  });

  it('stops a mode’s clock while a pause of it lasts', async () => {
    const states = replace(
      [{ id: 'm', layer: '0' }],
      [
        {
          on: { kind: 'enter', state: 'cast', id: 'ult' },
          action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 2 } },
        },
        {
          on: { kind: 'marker', skill: 'sk', at: 0 },
          action: { kind: 'pauseMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 1 } },
        },
      ],
    );
    cast.begin('ult');
    await frame(0.5);
    cast.begin('sk');
    await frame(0.1);
    const [mode] = states.on('mode');
    const left = mode.remaining;
    await frame(0.5);
    expect(mode.remaining).toBe(left);
    await frame(0.6);
    await frame(0.1);
    expect(mode.remaining).toBeLessThan(left);
    expect(mode.cause).toBe('ult');
  });

  it('opens a cast effect at its marker, for its window', async () => {
    const [character] = world.getEntitiesWithComponents([CombatStatesComponent]);
    const strikes = new CastEffectsComponent();
    character.addComponent(strikes);
    const effect: CastEffect = {
      kind: 'lay',
      center: 'caster',
      effect: { kind: 'blast', energy: 1000 },
    };
    replace(
      [],
      [
        {
          on: { kind: 'marker', skill: 'sk', at: 0.5 },
          action: { kind: 'effect', effect, lifetime: { kind: 'window', until: 0.5 } },
        },
      ],
    );
    cast.begin('sk');
    await frame(0.3);
    expect(strikes.active).toEqual([]);
    // A hit of no length is on for the frame that reaches it
    await frame(0.3);
    expect(strikes.active).toEqual([{ effect, seconds: Infinity, dealt: false }]);
    await frame(0.1);
    expect(strikes.active).toEqual([]);
  });
});
