import { describe, expect, it } from 'vitest';
import type { SkillSlotChange } from '@ecs/components/combat/SkillSlotsComponent';
import { hitVolumes } from '@ecs/components/combat/CastEffectsComponent';
import type { HGRPBattle, HGRPMontage, HGRPSkill, HGRPSkillAction } from '../../formats/battle';
import { hgrpClipCasts, hgrpCombat, hgrpCombatCasts, hgrpCombatPlan } from '../combat';
import { Physics } from '@physics';
import { HGRP_FIRE_HEAT } from '../../physique/data';
import {
  groundSlam,
  HGRP_LANDING,
  HGRP_BLOW_OFF_HEIGHT,
  HGRP_LAUNCH_SPREAD,
  HGRP_SWEEP,
} from '../castEffects';

const montage = (clip: string, length: number, loop = false): HGRPMontage => ({
  kind: 'clip',
  clips: { main: { clip, folder: 'laevat', length, humanoid: true, loop } },
});

const animation = (
  start: number,
  end: number,
  name: string,
  { startTime = 0, playbackSpeed = 1, blendDuration = 0 } = {},
): HGRPSkillAction => ({
  kind: 'animation',
  start,
  end,
  montage: name,
  blendDuration,
  playbackSpeed,
  startTime,
});

const cache = (start: number, end: number, skillId: string): HGRPSkillAction => ({
  kind: 'comboCache',
  start,
  end,
  mappings: [{ command: 'attack', skill: skillId }],
});

const skill = (
  durationFrame: number,
  exclusiveFrame: number,
  actions: HGRPSkillAction[],
): HGRPSkill => ({
  frameRate: 30,
  durationFrame,
  exclusiveFrame,
  blackboard: {},
  dummyAim: null,
  actions,
});

// Shaped after laevat's attack1 / attack2 and normal skill, bounda's attack3 branch, and
// sweetpie's combo cache to another character's normal skill
const BATTLE = {
  bundle: {
    attacks: ['a1', 'a2'],
    skill: 'sk',
    comboSkill: null,
    ultimate: null,
    dodge: null,
    held: ['a1', 'a2', 'a2_1', 'sk'],
    plunge: null,
  },
  modes: [],
  modeBuffs: {},
  skills: {
    a1: skill(120, 16, [
      cache(0, 33, 'a2'),
      animation(0, 120, 'Attack01'),
      { kind: 'allowNext', start: 10, end: 33, skills: ['a2'] },
    ]),
    a2: skill(105, 22, [
      animation(0, 105, 'Attack02'),
      cache(0, 24, 'a1'),
      cache(24, 30, 'a2_1'),
      cache(24, 30, 'other_attack'),
      { kind: 'allowNext', start: 24, end: 30, skills: ['a2_1', 'other'] },
    ]),
    a2_1: skill(150, 52, [
      animation(0, 8, 'Attack01'),
      animation(8, 18, 'Attack01', { startTime: 0.25, playbackSpeed: 0.5 }),
      // Starts once the skill is over: never plays
      animation(802, 866, 'Attack02'),
    ]),
    other_attack: skill(60, 30, [animation(0, 60, 'OtherAttack')]),
    sk: skill(282, 117, [
      animation(0, 80, 'Skill01', { blendDuration: 0.1 }),
      animation(80, 215, 'Skill01_end', { blendDuration: 0.067 }),
      animation(215, 282, 'Skill01', { startTime: 1.25, blendDuration: 0.1 }),
    ]),
  },
  montages: {
    Attack01: montage('attack_01', 4),
    Attack02: montage('attack_02', 3.5),
    Skill01: montage('normal_skill01', 3.5),
    Skill01_end: montage('normal_skill02', 4.5, true),
  },
} as unknown as HGRPBattle;

const combat = () => hgrpCombat(BATTLE, (clip) => `${clip.folder}/${clip.clip}`);

// The hooks of a plan that open and close modes, but for the ultimate key's exit
const modeHooks = (plan: ReturnType<typeof hgrpCombatPlan>) =>
  plan.hooks.filter((hook) => hook.action.kind !== 'changeKey' && hook.on.kind !== 'signal');

describe('hgrpCombat', () => {
  it('chains the attack list, then the skills its combo caches branch off to', () => {
    const { combo, parts, timing } = combat();
    expect(combo).toEqual(['a1', 'a2', 'a2_1']);
    expect(combo.map((id) => parts[id].map((part) => part.clip))).toEqual([
      ['laevat/attack_01'],
      ['laevat/attack_02'],
      ['laevat/attack_01', 'laevat/attack_01'],
    ]);
    expect(timing[0]).toEqual({
      chains: [{ start: 0, end: 1.1, next: 1 }],
      exclusive: 16 / 30,
      allows: [{ start: 1 / 3, end: 1.1, next: [1] }],
    });
    expect(timing[1].chains).toEqual([
      { start: 0, end: 0.8, next: 0 },
      { start: 0.8, end: 1, next: 2 },
    ]);
    // A skill outside the combo is not a segment
    expect(timing[1].allows).toEqual([{ start: 0.8, end: 1, next: [2] }]);
    expect(timing[2]).toEqual({ chains: [], exclusive: 52 / 30, allows: [] });
  });

  it('plays a skill’s animation actions in turn, each handing over where the next starts, looping as its clip does', () => {
    const { parts, keys } = combat();
    expect(keys).toEqual({ skill: ['sk'] });
    expect(parts.sk).toEqual([
      { clip: 'laevat/normal_skill01', from: 0, to: 80 / 30 / 3.5, speed: 1, loop: false },
      {
        clip: 'laevat/normal_skill02',
        from: 0,
        to: 135 / 30 / 4.5,
        speed: 1,
        loop: true,
        blend: 0.067,
      },
      {
        clip: 'laevat/normal_skill01',
        from: 1.25 / 3.5,
        to: (1.25 + 67 / 30) / 3.5,
        speed: 1,
        loop: false,
        blend: 0.1,
      },
    ]);
    // A slowed part plays its frames at its speed; the last plays to the skill's end at most
    expect(parts.a2_1[1].from).toBeCloseTo(0.25 / 4, 10);
    expect(parts.a2_1[1].to).toBeCloseTo((0.25 + (10 / 30) * 0.5) / 4, 10);
    expect(parts.a2[0].to).toBeCloseTo(105 / 30 / 3.5, 10);
  });

  it('leaves out a skill the character does not hold, whose montage another Animator has', () => {
    expect(combat().combo).not.toContain('other_attack');
    const casts = hgrpClipCasts(BATTLE, (clip) => `${clip.folder}/${clip.clip}`);
    expect(
      Object.values(casts)
        .flat()
        .map((cast) => cast.skill),
    ).not.toContain('other_attack');
  });

  it('leaves out a skill a copied mode maps to whose montages the character lacks', () => {
    const copied = {
      ...BATTLE,
      modes: [{ id: 'm', commands: [{ command: 'attack', skill: 'other_attack' }] }],
    } as unknown as HGRPBattle;
    expect(hgrpClipCasts(copied, (clip) => clip.clip)).toEqual(
      hgrpClipCasts(BATTLE, (clip) => clip.clip),
    );
  });

  it('refuses a montage a skill lacks', () => {
    const broken = {
      ...BATTLE,
      bundle: { attacks: ['a1'], held: [] },
      montages: {},
    } as unknown as HGRPBattle;
    expect(() => hgrpCombat(broken, (clip) => clip.clip)).toThrow(/no montage Attack01/);
  });
});

const blackboard = (key: string, value: number, dynamic = false) => ({
  [key]: { value, dynamic },
});
const fixed = (value: number) => value;

// Shaped after liino's ultimate (a loop the player moves in, ended early by the skill key's end
// skill) and lizhiyan's (a finisher on the ultimate key while its field lives)
const ULT_BATTLE = {
  templateId: 'chr_test',
  bundle: {
    attacks: ['a1'],
    skill: 'sk',
    ultimate: 'ult',
    comboSkill: 'cs',
    dodge: null,
    held: [],
    plunge: null,
  },
  modes: [],
  modeBuffs: {},
  entityBlackboard: {},
  skills: {
    a1: skill(30, 10, [animation(0, 30, 'Attack01')]),
    sk: skill(60, 30, [animation(0, 60, 'Skill01')]),
    cs: skill(60, 30, [animation(0, 60, 'Skill01')]),
    sk_end: skill(1, 0, []),
    ult: {
      ...skill(300, 290, [
        animation(0, 60, 'Skill01'),
        animation(60, 240, 'Skill01_end'),
        animation(240, 300, 'Skill01', { startTime: 1 }),
        {
          kind: 'changeSkill',
          start: 30,
          end: 240,
          slot: 'NormalSkill',
          skill: 'sk_end',
          lifeTime: 'finishByAction',
          duration: fixed(0),
          revertTo: null,
        },
        {
          kind: 'receiveMoveInput',
          start: 60,
          end: 240,
          duration: 15,
          speed: { kind: 'fixed', value: 3 },
          speedScale: 1,
          faceMove: true,
          turnSpeed: 180,
          withRootMotion: false,
        },
        {
          kind: 'listen',
          start: 30,
          end: 240,
          listeners: [
            {
              event: 'onAddedBuff',
              conditions: [
                {
                  kind: 'buffStack',
                  of: { kind: 'owner' },
                  buffs: ['ends'],
                  tags: [],
                  compare: 'gt',
                  value: 0,
                },
              ],
              actions: [{ kind: 'jump', start: 0, end: 0, dest: 255, conditions: [] }],
            },
          ],
        },
        { kind: 'allowNext', start: 30, end: 240, skills: ['sk_end'] },
      ]),
      blackboard: blackboard('duration_aura', 60),
    },
    ult2: skill(90, 80, [
      animation(0, 90, 'Attack02'),
      {
        kind: 'changeSkill',
        start: 10,
        end: 90,
        slot: 'UltimateSkill',
        skill: 'ult',
        lifeTime: 'infinite',
        duration: fixed(0),
        revertTo: null,
      },
    ]),
  },
  montages: BATTLE.montages,
} as unknown as HGRPBattle;

describe('hgrpCombatPlan', () => {
  const plan = hgrpCombatPlan(ULT_BATTLE, {
    keys: [{ key: 'ultimate', skill: 'ult2', seconds: { blackboard: 'duration_aura' } }],
    signals: { sk_end: ['ends'] },
  });

  it('reaches the skills the ultimate and the timelines put on the keys, but not a signal', () => {
    expect(plan.keys).toEqual({ skill: ['sk'], ultimate: ['ult', 'ult2'], comboSkill: ['cs'] });
    expect(plan.skills).toEqual(['a1', 'sk', 'ult', 'ult2', 'cs']);
    expect(plan.slots.base).toEqual({ skill: 'sk', ultimate: 'ult', comboSkill: 'cs' });
  });

  it('reads the key changes: for the ultimate blackboard’s seconds, the action, or for good', () => {
    const changes = (skill: string) =>
      plan.hooks.flatMap(({ on, action }): ({ at: number | 'enter' } & SkillSlotChange)[] =>
        action.kind !== 'changeKey'
          ? []
          : on.kind === 'marker' && on.skill === skill
            ? [{ at: on.at, ...action.change }]
            : on.kind === 'enter' && on.id === skill
              ? [{ at: 'enter', ...action.change }]
              : [],
      );
    expect(changes('ult')).toEqual([
      { at: 'enter', key: 'ultimate', skill: 'ult2', lifetime: { kind: 'seconds', seconds: 60 } },
      { at: 1, key: 'skill', skill: 'sk_end', lifetime: { kind: 'window', until: 8 } },
      { at: 1, key: 'ultimate', skill: 'sk_end', lifetime: { kind: 'window', until: 8 } },
    ]);
    expect(changes('ult2')).toEqual([
      { at: 1 / 3, key: 'ultimate', skill: 'ult', lifetime: { kind: 'permanent' } },
    ]);
  });

  it('jumps a cast forward on the signal its listener hears, from the parts it listens in', () => {
    expect(plan.jumps).toEqual([{ skill: 'ult', from: [0, 1], to: 2, at: (1 + 0.5) / 3.5 }]);
    expect(plan.slots.signals?.get('ult')).toEqual([{ on: 'sk_end', start: 1, end: 8, jump: 1 }]);
  });

  it('moves the caster within its move windows, and lets in what the cast allows', () => {
    const [window] = plan.moves.get('ult')!;
    expect(window).toMatchObject({ start: 2, end: 8, duration: 15, faceMove: true });
    expect(window.speed(0.5)).toBe(3);
    expect(window.turnSpeed).toBeCloseTo(Math.PI, 10);
    expect(plan.allows.get('ult')).toEqual([{ start: 1, end: 8, skills: ['sk_end'] }]);
  });

  it('casts the signal on the key of a channel that listens for it, beside the key a timeline puts it on', () => {
    // The ultimate's loop as the skill key's own channel, the end skill on no key of its own
    const ult = ULT_BATTLE.skills.ult as unknown as { actions: { kind: string }[] };
    const channel = {
      ...ULT_BATTLE,
      skills: {
        ...ULT_BATTLE.skills,
        sk: { ...ult, actions: ult.actions.filter((action) => action.kind !== 'changeSkill') },
      },
    } as unknown as HGRPBattle;
    const { hooks } = hgrpCombatPlan(channel, { signals: { sk_end: ['ends'] } });
    const ends = hooks.filter(
      ({ on, action }) =>
        on.kind === 'marker' && action.kind === 'changeKey' && action.change.skill === 'sk_end',
    );
    expect(ends).toEqual([
      expect.objectContaining({ on: { kind: 'marker', skill: 'ult', at: 1 } }),
      {
        on: { kind: 'marker', skill: 'sk', at: 1 },
        action: {
          kind: 'changeKey',
          change: { key: 'skill', skill: 'sk_end', lifetime: { kind: 'window', until: 8 } },
        },
      },
      {
        on: { kind: 'marker', skill: 'ult', at: 1 },
        action: {
          kind: 'changeKey',
          change: { key: 'ultimate', skill: 'sk_end', lifetime: { kind: 'window', until: 8 } },
        },
      },
    ]);
  });

  it('holds the player off every key’s skill until it may be cut short', () => {
    const { holds } = hgrpCombat(ULT_BATTLE, (clip) => clip.clip);
    expect(holds).toMatchObject({ sk: 1, cs: 1, ult: 290 / 30 });
  });

  it('casts the jumped part where the jump lands on the skill’s timeline', () => {
    const casts = hgrpCombatCasts(ULT_BATTLE);
    // Without the table entry, no jump: the template is not one the table knows
    expect(casts['ult_3@jump']).toBeUndefined();
    // Frame 240 is 8 s; the part's state is entered 1 s into its clip, its clock reading 1 there
    expect(casts.ult_3).toEqual({ skill: 'ult', cast: 'ult', offset: 7 });
  });

  it('opens no mode whose length is unknown', () => {
    const withMode = {
      ...ULT_BATTLE,
      modes: [
        {
          id: 'm',
          layer: 0,
          attacks: ['a1'],
          commands: null,
          model: null,
          locomotion: false,
        },
      ],
    } as unknown as HGRPBattle;
    const closed = hgrpCombatPlan(withMode, { mode: { id: 'm' } });
    expect(closed.modes).toEqual([]);
    expect(closed.hooks.filter((hook) => hook.action.kind !== 'changeKey')).toEqual([]);
    expect(closed.notes).toContain('mode m has no known length: not opened');
    const open = hgrpCombatPlan(withMode, { mode: { id: 'm', seconds: 10 } });
    expect(open.modes).toEqual([{ id: 'm', layer: 0, attack: 'a1' }]);
    expect(modeHooks(open)).toEqual([
      {
        on: { kind: 'enter', state: 'cast', id: 'ult' },
        action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 10 } },
      },
    ]);
  });

  // Shaped after laevat's ultimate: the endless buff of its mode is created by none of her
  // timelines, so the ultimate opens it for the table's length
  it('opens the table’s mode from the ultimate when no timeline creates its endless buff', () => {
    const ring = {
      ...ULT_BATTLE,
      modes: [
        {
          id: 'm',
          layer: 0,
          attacks: ['a1'],
          commands: null,
          model: null,
          locomotion: false,
        },
      ],
      modeBuffs: { ring: { modes: ['m'], endless: true } },
    } as unknown as HGRPBattle;
    expect(modeHooks(hgrpCombatPlan(ring, { mode: { id: 'm', seconds: 30 } }))).toEqual([
      {
        on: { kind: 'enter', state: 'cast', id: 'ult' },
        action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 30 } },
      },
    ]);
  });

  // Shaped after laevat's ultimate: while its mode is on the skill key casts a variant, whose
  // timeline creates a buff that stops the mode's clock
  it('maps the table’s keys while its mode is on, and pauses it where a timeline creates its pause buff', () => {
    const ring = {
      ...ULT_BATTLE,
      bundle: { ...ULT_BATTLE.bundle, held: ['sk', 'sk_ult', 'ult'] },
      modes: [
        {
          id: 'm',
          layer: 0,
          attacks: null,
          commands: null,
          model: null,
          locomotion: false,
        },
      ],
      skills: {
        ...ULT_BATTLE.skills,
        sk_ult: skill(60, 30, [
          animation(0, 60, 'Skill01'),
          { kind: 'createBuff', start: 0, end: 45, buffs: ['pause'], held: true },
        ]),
      },
    } as unknown as HGRPBattle;
    const plan = hgrpCombatPlan(ring, {
      mode: { id: 'm', seconds: 30, keys: { skill: 'sk_ult' }, pausedBy: ['pause'] },
    });
    expect(plan.modes).toEqual([{ id: 'm', layer: 0, keys: { skill: 'sk_ult' } }]);
    expect(plan.keys.skill).toEqual(['sk', 'sk_ult']);
    expect(plan.hooks).toContainEqual({
      on: { kind: 'marker', skill: 'sk_ult', at: 0 },
      action: { kind: 'pauseMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 1.5 } },
    });
  });

  it('ends the table’s mode with the ultimate key: by its exit skill, or at once without one', () => {
    const withMode = {
      ...ULT_BATTLE,
      modes: [{ id: 'm', layer: 0, attacks: null, commands: null, model: null, locomotion: null }],
      skills: { ...ULT_BATTLE.skills, out: skill(60, 30, [animation(0, 60, 'Skill01')]) },
    } as unknown as HGRPBattle;
    const entered = { kind: 'enter', state: 'mode', id: 'm', cause: 'ult' };
    const close = { kind: 'closeMode', mode: 'm' };
    const exits = (plan: ReturnType<typeof hgrpCombatPlan>) =>
      plan.hooks.filter(
        ({ on, action }) =>
          (on.kind === 'enter' && on.state === 'mode') || action.kind === 'closeMode',
      );
    const change = (to: string) => ({
      on: entered,
      action: {
        kind: 'changeKey',
        change: { key: 'ultimate', skill: to, lifetime: { kind: 'owner' } },
      },
    });

    const atOnce = hgrpCombatPlan(withMode, { mode: { id: 'm', seconds: 10 } });
    expect(atOnce.keys.ultimate).toEqual(['ult']);
    expect(exits(atOnce)).toEqual([
      change('ultimate_exit'),
      { on: { kind: 'signal', skill: 'ultimate_exit' }, action: close },
    ]);

    const bySkill = hgrpCombatPlan(withMode, { mode: { id: 'm', seconds: 10, exit: 'out' } });
    expect(bySkill.keys.ultimate).toEqual(['ult', 'out']);
    expect(exits(bySkill)).toEqual([
      change('out'),
      { on: { kind: 'enter', state: 'cast', id: 'out' }, action: close },
    ]);
  });

  // Shaped after zhuangfy's ultimate: the buff switching her mode lasts its own time and is
  // created as the transformation begins, partway into the ultimate
  it('opens the table’s mode where the ultimate creates the buff switching it', () => {
    const henshin = {
      ...ULT_BATTLE,
      bundle: { ...ULT_BATTLE.bundle, held: ['ult'] },
      modes: [
        {
          id: 'm',
          layer: 0,
          attacks: ['a1'],
          commands: null,
          model: null,
          locomotion: false,
        },
      ],
      modeBuffs: { base: { modes: ['m'], endless: false } },
      skills: {
        ...ULT_BATTLE.skills,
        ult: {
          ...ULT_BATTLE.skills.ult,
          actions: [
            ...ULT_BATTLE.skills.ult.actions,
            { kind: 'createBuff', start: 78, end: 81, buffs: ['base'], held: true },
          ],
        },
      },
    } as unknown as HGRPBattle;
    expect(modeHooks(hgrpCombatPlan(henshin, { mode: { id: 'm', seconds: 30 } }))).toEqual([
      {
        on: { kind: 'marker', skill: 'ult', at: 78 / ULT_BATTLE.skills.ult.frameRate },
        action: { kind: 'openMode', mode: 'm', lifetime: { kind: 'seconds', seconds: 30 } },
      },
    ]);
  });

  // Shaped after typhoea's floating: the skill key and the ultimate (when it is off) create a
  // buff of no end that switches the mode, an attack of the mode finishes it
  it('opens a mode where a timeline creates its endless buff, and closes it where one finishes it', () => {
    const floating = {
      ...ULT_BATTLE,
      bundle: { ...ULT_BATTLE.bundle, held: ['fa', 'sk', 'ult'] },
      modes: [
        {
          id: 'float',
          layer: 'float',
          attacks: ['fa'],
          commands: null,
          model: null,
          locomotion: false,
        },
      ],
      modeBuffs: { b: { modes: ['float'], endless: true } },
      skills: {
        ...ULT_BATTLE.skills,
        sk: skill(60, 30, [
          animation(0, 60, 'Skill01'),
          { kind: 'createBuff', start: 0, end: 60, buffs: ['b'], held: true },
        ]),
        ult: skill(60, 30, [
          animation(0, 60, 'Skill01'),
          {
            kind: 'branch',
            start: 0,
            end: 60,
            conditions: [
              {
                kind: 'buffStack',
                of: { kind: 'owner' },
                buffs: ['b'],
                tags: [],
                compare: 'eq',
                value: 0,
              },
            ],
            then: [{ kind: 'createBuff', start: 0, end: 60, buffs: ['b'], held: true }],
            else: [],
          },
        ]),
        fa: skill(60, 30, [
          animation(0, 60, 'Attack01'),
          { kind: 'finishBuff', start: 15, end: 18, buffs: ['b'] },
        ]),
      },
    } as unknown as HGRPBattle;
    const floatPlan = hgrpCombatPlan(floating, {});
    const { modes, combo } = floatPlan;
    expect(modes).toEqual([{ id: 'float', layer: 'float', attack: 'fa' }]);
    expect(modeHooks(floatPlan)).toEqual(
      expect.arrayContaining([
        {
          on: { kind: 'marker', skill: 'sk', at: 0 },
          action: { kind: 'openMode', mode: 'float', lifetime: { kind: 'endless' } },
        },
        {
          on: { kind: 'marker', skill: 'ult', at: 0 },
          action: { kind: 'openMode', mode: 'float', lifetime: { kind: 'endless' } },
        },
        {
          on: { kind: 'marker', skill: 'fa', at: 0.5 },
          action: { kind: 'closeMode', mode: 'float' },
        },
      ]),
    );
    expect(modeHooks(floatPlan)).toHaveLength(3);
    expect(combo).toContain('fa');
    // The table's length caps each opening
    const opens = modeHooks(
      hgrpCombatPlan(floating, { mode: { id: 'float', seconds: 30 } }),
    ).filter((hook) => hook.action.kind === 'openMode');
    expect(
      opens.every(
        (hook) =>
          hook.action.kind === 'openMode' &&
          hook.action.lifetime.kind === 'seconds' &&
          hook.action.lifetime.seconds === 30,
      ),
    ).toBe(true);
    expect(opens).toHaveLength(2);

    // A mode of its own stand and dashes stands and dodges in their clips
    const clip = (name: string) => ({
      clip: name,
      folder: 'c',
      length: 1,
      humanoid: true,
      loop: false,
    });
    const own = {
      ...floating,
      modes: [
        {
          ...floating.modes[0],
          locomotion: {
            stand: clip('float_loop'),
            dashes: { f: clip('float_f'), l: clip('float_l') },
          },
        },
      ],
    } as HGRPBattle;
    const { modes: ownModes, stances } = hgrpCombat(own, (c) => c.clip, {});
    expect(ownModes[0].locomotion).toBe('mode:float');
    expect(stances).toEqual([{ id: 'float', stand: 'float_loop', dodge: { forward: 'float_f' } }]);
    expect(hgrpCombat(floating, (c) => c.clip, {}).stances).toEqual([]);
  });
});

// Shaped after typhoea's floating attacks: each jumps at its start by the asked direction to a
// section of its own timeline, one shot each, and the mode's attack list goes from one to the
// next by the attacks counted, the last ending the mode
describe('a timeline in sections', () => {
  const angle = (compare: 'lt' | 'gt', value: number) => ({
    kind: 'compare',
    a: { key: 'move_input_angle' },
    compare,
    b: value,
  });
  const sectioned = (name: string) =>
    skill(120, 999, [
      {
        kind: 'branch',
        start: 0,
        end: 3,
        conditions: [angle('gt', -45), angle('lt', 45)],
        then: [{ kind: 'jump', start: 0, end: 3, dest: 30, conditions: [] }],
        else: [{ kind: 'jump', start: 0, end: 3, dest: 60, conditions: [] }],
      },
      animation(0, 25, name),
      animation(30, 55, name),
      animation(60, 85, name),
      { kind: 'canInterrupt', start: 10, end: 20 },
      { kind: 'canInterrupt', start: 40, end: 50 },
    ] as HGRPSkillAction[]);
  const battle = {
    ...BATTLE,
    bundle: { ...BATTLE.bundle, attacks: ['f1', 'f2'], held: ['f1', 'f2', 'sk'] },
    skills: { ...BATTLE.skills, f1: sectioned('Attack01'), f2: sectioned('Attack02') },
  } as unknown as HGRPBattle;

  it('plays the section its start jumps to straight ahead, on the timeline’s clock', () => {
    const { parts, timing, combo } = hgrpCombat(battle, (clip) => clip.clip, {});
    expect(parts.f1).toHaveLength(1);
    expect(parts.f1[0].to).toBeCloseTo(25 / 30 / 4);
    const casts = hgrpCombatCasts(battle);
    expect(casts.f1).toMatchObject({ offset: 1, jumped: true });
    // Its windows start with the section: the canInterrupt at frame 40
    const f1 = timing[combo.indexOf('f1')];
    expect(f1.exclusive).toBeCloseTo(10 / 30);
    // No combo cache of its own: the list's next attack, however long after
    expect(f1.chains).toEqual([{ start: 0, end: Infinity, next: combo.indexOf('f2') }]);
    expect(timing[combo.indexOf('f2')].chains).toEqual([]);
  });

  it('goes on along a mode’s attack list from the attack it starts with', () => {
    const moded = {
      ...battle,
      bundle: { ...battle.bundle, attacks: ['a1'], held: ['a1', 'f1', 'f2', 'sk'] },
      modes: [
        {
          id: 'float',
          layer: 'float',
          attacks: ['f1', 'f2'],
          commands: [{ command: 'attack', skill: 'f1' }],
          model: null,
          locomotion: false,
        },
      ],
      modeBuffs: { b: { modes: ['float'], endless: true } },
      skills: {
        ...battle.skills,
        sk: skill(60, 30, [
          animation(0, 60, 'Skill01'),
          { kind: 'createBuff', start: 0, end: 60, buffs: ['b'], held: true },
        ]),
      },
    } as unknown as HGRPBattle;
    const { timing, combo } = hgrpCombat(moded, (clip) => clip.clip, {});
    expect(timing[combo.indexOf('f1')].chains).toEqual([
      { start: 0, end: Infinity, next: combo.indexOf('f2') },
    ]);
  });
});

// The effects a plan's moves lay in the world, of one kind, by when
const laid = (plan: ReturnType<typeof hgrpCombatPlan>, kind: string) =>
  plan.hooks.flatMap(({ on, action }) =>
    on.kind === 'marker' &&
    action.kind === 'effect' &&
    action.effect.kind === 'lay' &&
    action.effect.effect.kind === kind
      ? [{ skill: on.skill, at: on.at, effect: action.effect }]
      : [],
  );

describe('the plunge', () => {
  const battle = {
    ...ULT_BATTLE,
    bundle: {
      ...ULT_BATTLE.bundle,
      plunge: { start: 'pl', end: 'pl_end', startDuration: 0.6, speed: 20 },
    },
    skills: {
      ...ULT_BATTLE.skills,
      pl: skill(1500, 1500, [animation(0, 30, 'Attack01'), animation(30, 1500, 'Skill01_end')]),
      pl_end: skill(90, 20, [animation(0, 90, 'Attack02')]),
    },
  } as unknown as HGRPBattle;

  it('plays the start skill’s parts in the air, the last looping, and ends in the end skill', () => {
    const { plunge, skills, parts } = hgrpCombat(battle, (clip) => clip.clip, {});
    expect(plunge).toMatchObject({ skill: 'pl', end: 'pl_end', dive: { start: 0.6, speed: 20 } });
    expect(plunge!.parts.map((part) => part.clip)).toEqual(['attack_01', 'normal_skill02']);
    expect(plunge!.parts[1].loop).toBe(true);
    // The end is a skill of the set; the start plays in the air, apart from them
    expect(skills).toContain('pl_end');
    expect(skills).not.toContain('pl');
    expect(parts.pl).toBeUndefined();
  });

  it('casts the start skill from its states, and falls at the character’s own speed without an override', () => {
    const casts = hgrpCombatCasts(battle);
    expect(casts.pl_2).toEqual({ skill: 'pl', cast: 'pl', offset: 1 });
    expect(casts.pl_end).toEqual({ skill: 'pl_end', cast: 'pl_end', offset: 0 });
    const plain = {
      ...battle,
      bundle: {
        ...battle.bundle,
        plunge: { start: 'pl', end: 'pl_end', startDuration: 0.6, speed: null },
      },
    } as unknown as HGRPBattle;
    expect(hgrpCombatPlan(plain, {}).plunge?.dive).toEqual({ start: 0.6 });
  });
  it('lands, a blast of the caster’s fall, at each of the end skill’s hits', () => {
    const landing = {
      ...battle,
      skills: {
        ...battle.skills,
        pl_end: skill(90, 20, [
          animation(0, 90, 'Attack02'),
          { kind: 'damage', start: 0, end: 5, types: [], target: { kind: 'target' }, sounds: [] },
        ]),
      },
    } as unknown as HGRPBattle;
    const impacts = hgrpCombatPlan(landing, {}).hooks.filter(
      ({ action }) => action.kind === 'effect' && action.effect.kind === 'lay',
    );
    expect(impacts).toEqual([
      {
        on: { kind: 'marker', skill: 'pl_end', at: 0 },
        action: {
          kind: 'effect',
          effect: HGRP_LANDING,
          lifetime: { kind: 'window', until: 5 / 30 },
        },
      },
    ]);
  });

  it('sweeps the blade all the way down, and over the swing of its landing’s hits', () => {
    const landing = {
      ...battle,
      skills: {
        ...battle.skills,
        pl_end: skill(90, 20, [
          animation(0, 90, 'Attack02'),
          { kind: 'damage', start: 3, end: 5, types: [], target: { kind: 'target' }, sounds: [] },
        ]),
      },
    } as unknown as HGRPBattle;
    const sweeps = hgrpCombatPlan(landing, {}).hooks.filter(
      ({ action }) => action.kind === 'effect' && action.effect.kind === 'sweep',
    );
    expect(sweeps).toEqual([
      {
        on: { kind: 'marker', skill: 'pl', at: 0 },
        action: { kind: 'effect', effect: HGRP_SWEEP, lifetime: { kind: 'window', until: 50 } },
      },
      {
        on: { kind: 'marker', skill: 'pl_end', at: 0 },
        action: {
          kind: 'effect',
          effect: HGRP_SWEEP,
          lifetime: { kind: 'window', until: (5 + 6) / 30 },
        },
      },
    ]);
  });
});

describe('cast effects', () => {
  const battle = {
    ...ULT_BATTLE,
    templateId: 'chr_0013_aglina',
    skills: {
      ...ULT_BATTLE.skills,
      sk: {
        ...skill(120, 30, [
          animation(0, 120, 'Skill01'),
          { kind: 'damage', start: 30, end: 33, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 45, end: 45, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 60, end: 60, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 75, end: 75, types: [], target: { kind: 'target' }, sounds: [] },
          {
            kind: 'damage',
            start: 105,
            end: 106,
            types: [],
            target: { kind: 'target' },
            sounds: [],
          },
        ]),
        // A reach the run time widens: its authored value
        blackboard: blackboard('radius', 5, true),
      },
      cs: {
        ...ULT_BATTLE.skills.cs,
        actions: [
          ...ULT_BATTLE.skills.cs.actions,
          { kind: 'damage', start: 48, end: 50, types: [], target: { kind: 'target' }, sounds: [] },
        ],
        blackboard: blackboard('radius', 3),
      },
      ult: {
        ...ULT_BATTLE.skills.ult,
        actions: [
          ...ULT_BATTLE.skills.ult.actions,
          { kind: 'damage', start: 60, end: 60, types: [], target: { kind: 'target' }, sounds: [] },
        ],
        blackboard: { ...blackboard('radius', 5), ...blackboard('duration', 6) },
      },
    },
  } as unknown as HGRPBattle;

  // The same under the ids HGRP_MOVE_EFFECTS lists aglina's skills by
  const IDS: Record<string, string> = {
    sk: 'chr_0013_aglina_normal_skill',
    cs: 'chr_0013_aglina_combo_skill',
    ult: 'chr_0013_aglina_ultimate_skill',
  };
  const { sk, cs, ult } = battle.skills;
  const aglina = {
    ...battle,
    bundle: { ...battle.bundle, skill: IDS.sk, comboSkill: IDS.cs, ultimate: IDS.ult },
    skills: { ...battle.skills, [IDS.sk]: sk, [IDS.cs]: cs, [IDS.ult]: ult },
  } as unknown as HGRPBattle;

  it('rejects a row reading a blackboard value its skill does not hold', () => {
    const lacking = {
      ...aglina,
      skills: { ...aglina.skills, [IDS.cs]: { ...cs, blackboard: {} } },
    } as unknown as HGRPBattle;
    expect(() => hgrpCombatPlan(lacking, {})).toThrow(
      /aglina_combo_skill: no blackboard value radius/,
    );
  });

  it('has the skills whose effects are all written sweep, slam and launch nothing besides', () => {
    const { hooks } = hgrpCombatPlan(aglina, {});
    expect(
      hooks.some(
        ({ on, action }) =>
          on.kind === 'marker' &&
          Object.values(IDS).includes(on.skill) &&
          action.kind === 'effect' &&
          action.effect.kind === 'sweep',
      ),
    ).toBe(false);
    expect(laid({ hooks } as ReturnType<typeof hgrpCombatPlan>, 'blast')).toEqual([]);
  });

  it('lays a core over the skill’s center for a moment at each pulse, lifting all its reach', () => {
    const cores = laid(hgrpCombatPlan(aglina, {}), 'field').filter(({ skill }) => skill === IDS.sk);
    expect(cores.map(({ at }) => at)).toEqual([1, 1.5, 2, 2.5]);
    const [{ effect }] = cores;
    expect(effect).toMatchObject({
      center: 'spawned',
      above: 1.5,
      effect: {
        region: { kind: 'cylinder', base: [0, -1.5, 0], radius: 5 },
        law: { kind: 'radial' },
        seconds: 0.4,
      },
    });
    const field = effect.effect;
    if (field.kind !== 'field' || field.law.kind !== 'radial') throw new Error('not a core');
    if (field.region.kind !== 'cylinder') throw new Error('no column');
    // Its column holds the core, which draws inward, and at the rim of its reach (beyond the
    // core) its pull up beats gravity
    const above = effect.above!;
    expect(field.region.height).toBeGreaterThan(above);
    const rim = Math.hypot(5, above);
    expect(field.law.core).toBeLessThan(rim);
    expect((-field.law.strength * above) / rim).toBeGreaterThan(9.81);
  });

  it('launches what lies over the combo skill’s target, floats it weightless, and holds the ultimate’s place still', () => {
    const plan = hgrpCombatPlan(aglina, {});
    const up = Math.sqrt(2 * 9.81 * 2);
    // Thrown 2 m up against gravity alone, each thing its own way, what flies over the place as
    // well as what lies on it
    expect(laid(plan, 'impulse')).toMatchObject([
      {
        skill: IDS.cs,
        effect: {
          center: { context: 'triggerpos' },
          effect: {
            region: { base: [0, 0, 0], radius: 3, height: 5 },
            velocity: [0, expect.closeTo(up), 0],
            spread: 0.3,
            ballistic: true,
          },
        },
      },
    ]);
    const [lift] = laid(plan, 'field').filter(({ skill }) => skill === IDS.cs);
    const [hold] = laid(plan, 'field').filter(({ skill }) => skill === IDS.ult);
    // Weightless for 3 s from where the launch would stop, as high as it throws what it reaches
    expect(lift).toMatchObject({
      skill: IDS.cs,
      effect: {
        effect: {
          region: { height: 7 },
          law: { kind: 'uniform', acceleration: [0, 9.81, 0] },
          damping: 0,
          delay: expect.closeTo(up / 9.81),
          seconds: 3,
        },
      },
    });
    expect(hold).toMatchObject({
      skill: IDS.ult,
      effect: {
        effect: { law: { kind: 'uniform', acceleration: [0, 0, 0] }, damping: 20, seconds: 6 },
      },
    });
  });

  it('lays nothing written for skills the table does not list', () => {
    const plan = hgrpCombatPlan(battle, {});
    expect([...laid(plan, 'field'), ...laid(plan, 'impulse')]).toEqual([]);
  });

  it('sweeps with the blade over the swing of each hit of an attack, on past it', () => {
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(30, 10, [
          animation(0, 30, 'Attack01'),
          { kind: 'damage', start: 6, end: 9, types: [], target: { kind: 'target' }, sounds: [] },
        ]),
      },
    } as unknown as HGRPBattle;
    const sweeps = hgrpCombatPlan(swinging, {}).hooks.filter(
      ({ action }) =>
        action.kind === 'effect' &&
        action.effect.kind === 'sweep' &&
        action.effect.tier === 'attack',
    );
    expect(sweeps).toEqual([
      {
        on: { kind: 'marker', skill: 'a1', at: 0 },
        action: {
          kind: 'effect',
          effect: HGRP_SWEEP,
          lifetime: { kind: 'window', until: 0.5 },
        },
      },
    ]);
  });

  it('sweeps each hit’s swing from where the one before ended, to the next hit’s start', () => {
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(60, 10, [
          animation(0, 60, 'Attack01'),
          { kind: 'damage', start: 9, end: 9, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 12, end: 13, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 30, end: 30, types: [], target: { kind: 'target' }, sounds: [] },
        ]),
      },
    } as unknown as HGRPBattle;
    const windows = hgrpCombatPlan(swinging, {})
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'a1')
      .flatMap(({ on, action }) =>
        on.kind === 'marker' && action.kind === 'effect' && action.effect.kind === 'sweep'
          ? [[on.at * 30, action.lifetime.kind === 'window' ? action.lifetime.until * 30 : -1]]
          : [],
      );
    expect(windows.map((w) => w.map((frame) => Math.round(frame)))).toEqual([
      [0, 12],
      [12, 19],
      [19, 36],
    ]);
  });

  it('sweeps each hit over the burst of the hands’ speed it lands in, or the nearest it trails', () => {
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(60, 10, [
          animation(0, 60, 'Attack01'),
          { kind: 'damage', start: 12, end: 13, types: [], target: { kind: 'target' }, sounds: [] },
          { kind: 'damage', start: 30, end: 30, types: [], target: { kind: 'target' }, sounds: [] },
        ]),
      },
    } as unknown as HGRPBattle;
    // The hands come to a stop every 10 frames of the clip; the second hit falls on a stop, after
    // the burst before it and before the one after
    const swing = (_: unknown, time: number) => Math.abs(Math.sin((Math.PI * time * 30) / 10));
    const windows = hgrpCombatPlan(swinging, {}, swing)
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'a1')
      .flatMap(({ on, action }) =>
        on.kind === 'marker' && action.kind === 'effect' && action.effect.kind === 'sweep'
          ? [[on.at * 30, action.lifetime.kind === 'window' ? action.lifetime.until * 30 : -1]]
          : [],
      );
    expect(windows.map((w) => w.map((frame) => Math.round(frame)))).toEqual([
      [10, 20],
      [20, 40],
    ]);
  });

  it('sweeps with the blade over the frames its hit box searches, touching ones as one', () => {
    const search = (start: number, end: number) =>
      ({
        kind: 'findTarget',
        key: 'tar',
        search: { finder: { kind: 'hitBox', faction: 'anti', shapes: [] } },
        start,
        end,
      }) as unknown as HGRPSkillAction;
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(30, 10, [animation(0, 30, 'Attack01'), search(12, 13), search(13, 15)]),
      },
    } as unknown as HGRPBattle;
    const windows = hgrpCombatPlan(swinging, {})
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'a1')
      .flatMap(({ on, action }) =>
        on.kind === 'marker' && action.kind === 'effect' && action.effect.kind === 'sweep'
          ? [[on.at, action.lifetime.kind === 'window' ? action.lifetime.until : -1]]
          : [],
      );
    expect(windows).toEqual([[0, 0.7]]);
  });

  it('aims a sweep flat the way its hit volumes on the caster reach, and none without them', () => {
    const search = (start: number, end: number, offset: number[], positionRef = 0) =>
      ({
        kind: 'findTarget',
        key: 'tar',
        search: {
          center: { kind: 'source' },
          finder: {
            kind: 'hitBox',
            faction: 'anti',
            shapes: [
              {
                kind: 'sphere',
                positionRef,
                positionMount: 'None',
                offset,
                rotation: [0, 0, 0, 1],
                radius: 1,
              },
            ],
          },
        },
        start,
        end,
      }) as unknown as HGRPSkillAction;
    const damage = (start: number, end: number) =>
      ({ kind: 'damage', start, end, types: [] }) as unknown as HGRPSkillAction;
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(30, 10, [
          animation(0, 30, 'Attack01'),
          search(6, 7, [1, 1, 1]),
          search(20, 21, [0, 0, 2], 1),
          damage(20, 21),
        ]),
      },
    } as unknown as HGRPBattle;
    const aims = hgrpCombatPlan(swinging, {})
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'a1')
      .flatMap(({ action }) =>
        action.kind === 'effect' && action.effect.kind === 'sweep' ? [action.effect.aim] : [],
      );
    expect(aims[1]).toBeUndefined();
    aims[0]!.forEach((value, i) =>
      expect(value).toBeCloseTo([Math.SQRT1_2, 0, Math.SQRT1_2][i], 12),
    );
  });

  it('opens the volumes of a hit box search as a hit area over its frames', () => {
    const box = {
      kind: 'box',
      positionRef: 0,
      positionMount: 'None',
      offset: [0, 1, 1],
      rotation: [0, 0, 0, 1],
      size: [2, 2, 3],
    };
    const sector = {
      kind: 'cylinder',
      positionRef: 1,
      positionMount: 'None',
      offset: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      radius: 3,
      innerRadius: 0,
      height: 2,
      angle: 120,
    };
    const sized = { ...sector, radius: { key: 'radius' } };
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(30, 10, [
          animation(0, 30, 'Attack01'),
          {
            kind: 'findTarget',
            key: 'tar',
            search: { finder: { kind: 'hitBox', faction: 'anti', shapes: [box, sector, sized] } },
            start: 12,
            end: 13,
          } as unknown as HGRPSkillAction,
        ]),
      },
    } as unknown as HGRPBattle;
    const areas = hgrpCombatPlan(swinging, {})
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'a1')
      .flatMap(({ on, action }) =>
        on.kind === 'marker' && action.kind === 'effect' && action.effect.kind === 'hitArea'
          ? [{ at: on.at, effect: action.effect }]
          : [],
      );
    expect(areas).toEqual([
      {
        at: 0.4,
        effect: {
          kind: 'hitArea',
          shapes: [
            {
              known: true,
              offset: [0, 1, 1],
              rotation: [0, 0, 0, 1],
              shape: 'box',
              size: [2, 2, 3],
            },
            {
              known: false,
              offset: [0, 0, 0],
              rotation: [0, 0, 0, 1],
              shape: 'cylinder',
              radius: 3,
              inner: 0,
              height: 2,
              angle: 120,
            },
          ],
        },
      },
    ]);
  });

  it('sweeps with the blade while an aura that strikes goes with the caster, its volume the hit area', () => {
    const aura = (inner: string) => ({
      kind: 'aura',
      root: { kind: 'owner' },
      follows: true,
      perTarget: 1,
      shape: {
        kind: 'box',
        positionRef: 0,
        positionMount: 'None',
        offset: [0, 1, 1],
        rotation: [0, 0, 0, 1],
        size: [4, 3, 4],
      },
      actions: [{ kind: inner, types: [], start: 12, end: 18 }],
      start: 12,
      end: 18,
    });
    const effectsOf = (inner: string) =>
      hgrpCombatPlan(
        {
          ...battle,
          skills: {
            ...battle.skills,
            a1: skill(30, 10, [
              animation(0, 30, 'Attack01'),
              aura(inner) as unknown as HGRPSkillAction,
            ]),
          },
        } as unknown as HGRPBattle,
        {},
      ).hooks.flatMap(({ on, action }) =>
        on.kind === 'marker' && on.skill === 'a1' && action.kind === 'effect'
          ? [action.effect]
          : [],
      );
    const struck = effectsOf('damage');
    expect(struck.map(({ kind }) => kind)).toEqual(['sweep', 'hitArea']);
    expect(struck[0]).toMatchObject({ aim: [0, 0, 1] });
    expect(struck[1]).toMatchObject({ shapes: [{ shape: 'box', size: [4, 3, 4] }] });
    expect(effectsOf('createBuff')).toEqual([]);
  });

  it('slams where HGRP_MOVE_EFFECTS has a skill slam, as heavy as its key, and sweeps all the same', () => {
    const id = 'chr_0031_mifu_ultimate_skill';
    const ult = {
      ...ULT_BATTLE.skills.ult,
      actions: [
        ...ULT_BATTLE.skills.ult.actions,
        { kind: 'damage', start: 102, end: 102, types: [], target: { kind: 'target' }, sounds: [] },
      ],
    };
    const { hooks } = hgrpCombatPlan(
      {
        ...ULT_BATTLE,
        bundle: {
          ...ULT_BATTLE.bundle,
          ultimate: id,
          plunge: { start: 'pl', end: 'pl_end', startDuration: 0.6, speed: null },
        },
        skills: {
          ...ULT_BATTLE.skills,
          pl: skill(1500, 1500, [animation(0, 1500, 'Skill01_end')]),
          pl_end: {
            ...skill(90, 20, [animation(0, 90, 'Attack02')]),
            blackboard: blackboard('atk_scale', 1),
          },
          [id]: ult,
        },
      } as unknown as HGRPBattle,
      {},
    );
    const effects = hooks.flatMap(({ on, action }) =>
      on.kind === 'marker' && on.skill === id && action.kind === 'effect'
        ? [{ at: on.at, effect: action.effect }]
        : [],
    );
    expect(effects.filter(({ effect }) => effect.kind === 'lay')).toEqual([
      { at: 100 / 30, effect: groundSlam({ onCaster: [0, 0, 2.5] }, 1, 'ultimate') },
    ]);
    expect(effects.some(({ effect }) => effect.kind === 'sweep')).toBe(true);
  });

  it('slams the ground where a hit lands about a center on the ground, by its coefficient over the plunge landing’s', () => {
    const search = (key: string, center: unknown, centerToGround: boolean, start: number) =>
      ({
        kind: 'findTarget',
        key,
        search: { center, centerToGround, finder: { kind: 'none' } },
        start,
        end: start,
      }) as unknown as HGRPSkillAction;
    const hit = (start: number) =>
      ({ kind: 'damage', start, end: start + 3, types: [] }) as unknown as HGRPSkillAction;
    const caster = { kind: 'source' };
    const aim = { kind: 'context', key: 'aim' };
    const slamming = {
      ...battle,
      bundle: {
        ...battle.bundle,
        plunge: { start: 'pl', end: 'pl_end', startDuration: 0.6, speed: null },
      },
      skills: {
        ...battle.skills,
        pl: skill(30, 30, [animation(0, 30, 'Attack01')]),
        pl_end: {
          ...skill(30, 10, [animation(0, 30, 'Attack02'), hit(3)]),
          blackboard: { atk_scale: { value: 0.5, dynamic: false } },
        },
        a1: {
          ...skill(60, 10, [
            animation(0, 60, 'Attack01'),
            // Aimed on the ground ahead of its hits: no hit of its own
            search('aim', caster, true, 0),
            // The same hit on the ground twice (a branch's alternatives) is one slam
            search('tar', caster, true, 12),
            search('tar', caster, true, 12),
            hit(12),
            // About the point aimed on the ground
            search('tar', aim, false, 30),
            hit(30),
            // Off the ground, or about a target
            search('tar', caster, false, 45),
            search('tar', { kind: 'target' }, true, 45),
            hit(45),
            // An entity born on the point aimed on the ground deals its first hit from there
            {
              kind: 'spawn',
              entity: 'bolt',
              skill: 'a1_bolt',
              at: aim,
              start: 48,
              end: 48,
            } as unknown as HGRPSkillAction,
          ]),
          blackboard: { atk_scale: { value: 2.5, dynamic: false } },
        },
        a1_bolt: {
          ...skill(30, 10, [hit(3), hit(9)]),
          blackboard: { atk_scale: { value: 0.25, dynamic: false } },
        },
      },
    } as unknown as HGRPBattle;
    const slams = laid(hgrpCombatPlan(slamming, {}), 'blast').filter(({ skill }) => skill === 'a1');
    expect(slams).toEqual([
      { skill: 'a1', at: 0.4, effect: groundSlam('caster', 5) },
      { skill: 'a1', at: 1, effect: groundSlam({ context: 'aim' }, 5) },
      { skill: 'a1', at: 1.7, effect: groundSlam({ context: 'aim' }, 0.5) },
    ]);
    // Without a plunging attack to weigh them against, no slam
    const unweighed = laid(hgrpCombatPlan({ ...slamming, bundle: battle.bundle }, {}), 'blast');
    expect(unweighed).toEqual([]);
    // A hit on the ground that throws its targets up is no slam
    const a1 = slamming.skills.a1;
    const thrown = {
      ...slamming,
      skills: {
        ...slamming.skills,
        a1: {
          ...a1,
          actions: [
            ...a1.actions,
            {
              kind: 'airborne',
              target: { kind: 'context', key: 'tar' },
              height: 2,
              start: 12,
              end: 15,
            },
          ],
        },
      },
    } as unknown as HGRPBattle;
    const left = laid(hgrpCombatPlan(thrown, {}), 'blast')
      .filter(({ skill }) => skill === 'a1')
      .map(({ at }) => at);
    expect(left).toEqual([1, 1.7]);
  });

  it('launches what lies in the hit volumes its targets were found in, up to the data’s height', () => {
    const box = {
      kind: 'box',
      positionRef: 0,
      positionMount: 'None',
      offset: [0, 1, 2],
      rotation: [0, 0, 0, 1],
      size: [3, 2, 3],
    };
    const found = (center: unknown, shapes: unknown[], start: number) =>
      ({
        kind: 'findTarget',
        key: 'tar',
        search: { center, finder: { kind: 'hitBox', faction: 'anti', shapes } },
        start,
        end: start + 1,
      }) as unknown as HGRPSkillAction;
    const airborne = (height: unknown, start: number) =>
      ({
        kind: 'airborne',
        target: { kind: 'context', key: 'tar' },
        forced: false,
        height,
        duration: 1,
        speedFactor: 3,
        start,
        end: start + 3,
      }) as unknown as HGRPSkillAction;
    const elsewhere = { ...box, positionRef: 1 };
    const launching = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: {
          ...skill(90, 10, [
            animation(0, 90, 'Attack01'),
            found({ kind: 'owner' }, [box], 12),
            airborne({ key: 'h' }, 12),
            // No throw up: no launch
            airborne(0, 13),
            // Volumes on a center that is not the caster
            found({ kind: 'context', key: 'aim' }, [elsewhere], 40),
            airborne(2, 41),
          ]),
          blackboard: { h: { value: 2.1, dynamic: false } },
        },
      },
    } as unknown as HGRPBattle;
    const plan = hgrpCombatPlan(launching, {});
    expect(laid(plan, 'impulse')).toEqual([
      {
        skill: 'a1',
        at: 0.4,
        effect: {
          kind: 'lay',
          center: 'caster',
          effect: {
            kind: 'impulse',
            region: hitVolumes([
              {
                known: true,
                offset: [0, 1, 2],
                rotation: [0, 0, 0, 1],
                shape: 'box',
                size: [3, 2, 3],
              },
            ]),
            velocity: [0, Math.sqrt(2 * Physics.const.GRAVITY * 2.1), 0],
            spread: HGRP_LAUNCH_SPREAD,
            ballistic: true,
          },
        },
      },
    ]);
    expect(plan.notes.some((note) => note.includes('a1 throws at frame 41'))).toBe(true);
  });

  it('throws what lies in a hit’s volumes as its data throws the enemies it blows off or pushes', () => {
    const at = (start: number) => ({ start, end: start + 1 });
    const target = { kind: 'context', key: 'tar' };
    const blow = (type: string, height: number | null, start: number) => ({
      kind: 'blowOff',
      target,
      distance: 4,
      distanceRandom: 0,
      height,
      direction: { type, between: null, betweenMounts: false, invert: false, clampToXZ: true },
      duration: 0,
      ...at(start),
    });
    const search = {
      center: { kind: 'owner' },
      finder: {
        kind: 'hitBox',
        faction: 'anti',
        shapes: [
          {
            kind: 'sphere',
            positionRef: 0,
            positionMount: 'None',
            offset: [0, 0, 1],
            rotation: [0, 0, 0, 1],
            radius: 2,
          },
        ],
      },
    };
    const throwing = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(90, 10, [
          animation(0, 90, 'Attack01'),
          { kind: 'findTarget', key: 'tar', search, ...at(10) },
          // One hit's throws: the last of them stands
          blow('sourceForward', 2, 10),
          blow('sourceForward', null, 11),
          blow('sourceToTarget', 2, 30),
          {
            kind: 'pushBack',
            target,
            from: { kind: 'source' },
            direction: 'sourceToTarget',
            distance: 2,
            duration: 0.5,
            distanceCurve: false,
            ...at(50),
          },
          blow('cameraForward', 2, 70),
        ] as unknown as HGRPSkillAction[]),
      },
    } as unknown as HGRPBattle;
    const plan = hgrpCombatPlan(throwing, {});
    const thrown = laid(plan, 'impulse').map(({ at: time, effect }) => {
      if (effect.kind !== 'lay' || effect.effect.kind !== 'impulse') throw new Error('no impulse');
      return { time, velocity: effect.effect.velocity, ballistic: effect.effect.ballistic };
    });
    expect(thrown).toHaveLength(3);
    const g = Physics.const.GRAVITY;
    const flat = thrown[0].velocity as number[];
    expect(thrown[0].time).toBeCloseTo(11 / 30);
    expect(flat[1]).toBeCloseTo(Math.sqrt(2 * g * HGRP_BLOW_OFF_HEIGHT));
    expect((flat[2] * 2 * flat[1]) / g).toBeCloseTo(4);
    const away = thrown[1].velocity as { away: number; up: number };
    expect(away.up).toBeCloseTo(Math.sqrt(2 * g * 2));
    expect((away.away * 2 * away.up) / g).toBeCloseTo(4);
    expect(thrown[2]).toMatchObject({ velocity: { away: 4, up: 0 }, ballistic: false });
    expect(plan.notes.some((note) => note.includes('a1 throws at frame 70'))).toBe(true);
  });

  it('lays heat in the volumes of the hits that burn, as hot as their move’s tier', () => {
    const box = {
      kind: 'box',
      positionRef: 0,
      positionMount: 'None',
      offset: [0, 1, 2],
      rotation: [0, 0, 0, 1],
      size: [3, 2, 3],
    };
    const found = (start: number) =>
      ({
        kind: 'findTarget',
        key: 'tar',
        search: {
          center: { kind: 'owner' },
          finder: { kind: 'hitBox', faction: 'anti', shapes: [box] },
        },
        start,
        end: start + 1,
      }) as unknown as HGRPSkillAction;
    const damage = (start: number, types: string[]) =>
      ({ kind: 'damage', start, end: start + 1, types }) as unknown as HGRPSkillAction;
    const withSkills = (sk: HGRPSkillAction[], a1: HGRPSkillAction[]) =>
      ({
        ...battle,
        skills: {
          ...battle.skills,
          sk: { ...battle.skills.sk, actions: [animation(0, 120, 'Skill01'), ...sk] },
          a1: skill(90, 10, [animation(0, 90, 'Attack01'), ...a1]),
        },
      }) as unknown as HGRPBattle;
    const heats = (of: HGRPBattle) => laid(hgrpCombatPlan(of, {}), 'heat');
    const region = hitVolumes([
      { known: true, offset: [0, 1, 2], rotation: [0, 0, 0, 1], shape: 'box', size: [3, 2, 3] },
    ]);
    const heat = (tier: 'attack' | 'skill') => ({
      kind: 'lay',
      center: 'caster',
      effect: { kind: 'heat', region, ...HGRP_FIRE_HEAT[tier] },
    });
    // A fire hit burns, of the skill or of the attack, and a physical hit does not; the hit
    // at frame 60 states no damage, and most damage here is physical
    const mixed = withSkills(
      [found(12), damage(12, ['fire']), found(30), damage(30, ['physical']), found(60)],
      [
        found(6),
        damage(6, ['fire']),
        found(20),
        damage(20, ['physical']),
        damage(22, ['physical']),
      ],
    );
    expect(heats(mixed)).toEqual([
      { skill: 'a1', at: 0.2, effect: heat('attack') },
      { skill: 'sk', at: 0.4, effect: heat('skill') },
    ]);
    // A character whose damage is fire burns with the hits its timeline states no damage for
    const fiery = withSkills([found(60)], [found(6), damage(6, ['fire'])]);
    expect(heats(fiery)).toEqual([
      { skill: 'a1', at: 0.2, effect: heat('attack') },
      { skill: 'sk', at: 2, effect: heat('skill') },
    ]);
  });

  it('sweeps with the blade at each hit of a skill on a key, as heavy as its key', () => {
    // A character none of whose skills' effects are written
    const unwritten = { ...battle, templateId: 'chr_test' } as HGRPBattle;
    const tiers = hgrpCombatPlan(unwritten, {})
      .hooks.filter(({ on }) => on.kind === 'marker' && on.skill === 'sk')
      .flatMap(({ action }) =>
        action.kind === 'effect' && action.effect.kind === 'sweep' ? [action.effect.tier] : [],
      );
    expect(tiers.length).toBeGreaterThan(0);
    expect(tiers.every((tier) => tier === 'skill')).toBe(true);
  });
});
