import { describe, expect, it } from 'vitest';
import type { SkillSlotChange } from '@ecs/components/combat/SkillSlotsComponent';
import type { HGRPBattle, HGRPMontage, HGRPSkill, HGRPSkillAction } from '../../formats/battle';
import { hgrpClipCasts, hgrpCombat, hgrpCombatCasts, hgrpCombatPlan } from '../combat';
import { HGRP_SWEEP, hgrpImpact } from '../castEffects';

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

// The hooks of a plan that open and close modes
const modeHooks = (plan: ReturnType<typeof hgrpCombatPlan>) =>
  plan.hooks.filter((hook) => hook.action.kind !== 'changeKey');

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

  it('casts the signal on the key of a channel that listens for it, but not where a timeline puts it there', () => {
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
          { kind: 'createBuff', start: 0, end: 45, buffs: ['pause'] },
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
            { kind: 'createBuff', start: 78, end: 81, buffs: ['base'] },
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
          { kind: 'createBuff', start: 0, end: 60, buffs: ['b'] },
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
            then: [{ kind: 'createBuff', start: 0, end: 60, buffs: ['b'] }],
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
          { kind: 'createBuff', start: 0, end: 60, buffs: ['b'] },
        ]),
      },
    } as unknown as HGRPBattle;
    const { timing, combo } = hgrpCombat(moded, (clip) => clip.clip, {});
    expect(timing[combo.indexOf('f1')].chains).toEqual([
      { start: 0, end: Infinity, next: combo.indexOf('f2') },
    ]);
  });
});

describe('the plunge', () => {
  const battle = {
    ...ULT_BATTLE,
    bundle: { ...ULT_BATTLE.bundle, plunge: { start: 'pl', end: 'pl_end', speed: 20 } },
    skills: {
      ...ULT_BATTLE.skills,
      pl: skill(1500, 1500, [animation(0, 30, 'Attack01'), animation(30, 1500, 'Skill01_end')]),
      pl_end: skill(90, 20, [animation(0, 90, 'Attack02')]),
    },
  } as unknown as HGRPBattle;

  it('plays the start skill’s parts in the air, the last looping, and ends in the end skill', () => {
    const { plunge, skills, parts } = hgrpCombat(battle, (clip) => clip.clip, {});
    expect(plunge).toMatchObject({ skill: 'pl', end: 'pl_end', dive: { speed: 20 } });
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
      bundle: { ...battle.bundle, plunge: { start: 'pl', end: 'pl_end', speed: null } },
    } as unknown as HGRPBattle;
    expect(hgrpCombatPlan(plain, {}).plunge?.dive).toEqual({});
  });
  it('lands, an impact as heavy as the end skill’s energy coefficient, at each of its hits', () => {
    const landing = {
      ...battle,
      skills: {
        ...battle.skills,
        pl_end: {
          ...skill(90, 20, [animation(0, 90, 'Attack02'), { kind: 'damage', start: 0, end: 5 }]),
          blackboard: blackboard('atk_scale', 0.7),
        },
      },
    } as unknown as HGRPBattle;
    const impacts = (of: HGRPBattle) =>
      hgrpCombatPlan(of, {}).hooks.filter(
        ({ action }) => action.kind === 'effect' && action.effect.kind === 'impact',
      );
    expect(impacts(landing)).toEqual([
      {
        on: { kind: 'marker', skill: 'pl_end', at: 0 },
        action: {
          kind: 'effect',
          effect: hgrpImpact('caster', 0.7),
          lifetime: { kind: 'window', until: 5 / 30 },
        },
      },
    ]);
    // A landing whose data has no coefficient is noted, not guessed
    const unweighed = {
      ...landing,
      skills: { ...landing.skills, pl_end: { ...landing.skills.pl_end, blackboard: {} } },
    } as unknown as HGRPBattle;
    expect(impacts(unweighed)).toEqual([]);
    expect(hgrpCombatPlan(unweighed, {}).notes).toContain(
      'pl_end has no atk_scale: its impact on the ground is not dealt',
    );
  });
});

describe('cast effects', () => {
  // The aglina entry of HGRP_SKILL_EFFECTS: a core over the skill key's skill's center at each of
  // its pulses (the hits before its burst), as far as its blackboard `radius` reaches
  const battle = {
    ...ULT_BATTLE,
    templateId: 'chr_0013_aglina',
    skills: {
      ...ULT_BATTLE.skills,
      sk: {
        ...skill(120, 30, [
          animation(0, 120, 'Skill01'),
          { kind: 'damage', start: 30, end: 33 },
          { kind: 'damage', start: 45, end: 45 },
          { kind: 'damage', start: 60, end: 60 },
          { kind: 'damage', start: 75, end: 75 },
          { kind: 'damage', start: 105, end: 106 },
        ]),
        // A reach the run time widens: its authored value
        blackboard: blackboard('radius', 5, true),
      },
      cs: {
        ...ULT_BATTLE.skills.cs,
        actions: [...ULT_BATTLE.skills.cs.actions, { kind: 'damage', start: 48, end: 50 }],
        blackboard: blackboard('radius', 3),
      },
      ult: {
        ...ULT_BATTLE.skills.ult,
        actions: [...ULT_BATTLE.skills.ult.actions, { kind: 'damage', start: 60, end: 60 }],
        blackboard: { ...blackboard('radius', 5), ...blackboard('duration', 6) },
      },
    },
  } as unknown as HGRPBattle;

  it('rejects a rule reading a blackboard value its skill does not hold', () => {
    const lacking = {
      ...battle,
      skills: { ...battle.skills, cs: { ...battle.skills.cs, blackboard: {} } },
    } as unknown as HGRPBattle;
    expect(() => hgrpCombatPlan(lacking, {})).toThrow(/cs: no blackboard value radius/);
  });

  it('lays a core over the skill’s center for a moment at each pulse, lifting all its reach', () => {
    const cores = hgrpCombatPlan(battle, {}).hooks.filter(
      ({ on, action }) =>
        on.kind === 'marker' &&
        on.skill === 'sk' &&
        action.kind === 'effect' &&
        action.effect.kind === 'field',
    );
    expect(cores.map(({ on }) => on)).toEqual(
      [1, 1.5, 2, 2.5].map((at) => ({ kind: 'marker', skill: 'sk', at })),
    );
    const [{ action }] = cores;
    expect(action).toMatchObject({
      effect: {
        area: { center: 'spawned', radius: 5, above: 0 },
        at: 1.5,
        law: { kind: 'radial' },
      },
      lifetime: { kind: 'seconds', seconds: 0.4 },
    });
    if (action.kind !== 'effect' || action.effect.kind !== 'field') throw new Error('no field');
    const { area, at, law } = action.effect;
    if (law.kind !== 'radial') throw new Error('not radial');
    // Its column holds the core, which draws inward, and at the rim of its reach (beyond the
    // core) its pull up beats gravity
    expect(area.height).toBeGreaterThan(at!);
    const rim = Math.hypot(5, at!);
    expect(law.core).toBeLessThan(rim);
    expect((-law.strength * at!) / rim).toBeGreaterThan(9.81);
  });

  it('sets off an impact at each declared hit on the ground, as heavy as its move, where it lands', () => {
    const impulse = (start: number, amplitude: number): HGRPSkillAction => ({
      kind: 'cameraImpulse',
      start,
      end: start,
      amplitude,
      frequency: 1,
      duration: 0.2,
      signal: 'shake',
      legacy: true,
      shake2D: true,
      randomize: true,
      repeat: 'loop',
      envelope: {
        attack: 0,
        sustain: 0.1,
        decay: 0.1,
        attackShape: null,
        decayShape: null,
        holdForever: false,
        scaleWithImpact: false,
      },
      radius: 100,
      dissipation: { mode: 'exponential', distance: 100 },
      mount: 'None',
      offset: [0, 0, 0],
    });
    // The slam's hit searches around the point the cast keeps as `triggerpos`
    const selector = {
      kind: 'findTarget',
      start: 60,
      end: 61,
      key: 'hit',
      search: { center: { kind: 'context', key: 'triggerpos' }, finder: { kind: 'none' } },
    };
    const shaking = {
      ...battle,
      templateId: 'chr_test',
      skills: {
        ...battle.skills,
        // An attack's hit that shakes lightly, then shakes again with no hit on the ground; a
        // skill's slam that shakes hard
        a1: {
          ...skill(30, 10, [animation(0, 30, 'Attack01'), impulse(6, -0.04), impulse(20, 0.3)]),
          blackboard: blackboard('atk_scale', 0.3),
        },
        sk: {
          ...battle.skills.sk,
          blackboard: { ...battle.skills.sk.blackboard, ...blackboard('atk_scale', 2) },
          // Its aftershock two frames on lands where the hit does
          actions: [
            ...battle.skills.sk.actions,
            { kind: 'damage', start: 60, end: 61 },
            selector,
            impulse(60, 0.4),
            impulse(61, 0.1),
          ],
        },
      },
    } as unknown as HGRPBattle;
    const impacts = hgrpCombatPlan(shaking, {}, { a1: [0], sk: [0, 1] }).hooks.filter(
      ({ action }) => action.kind === 'effect' && action.effect.kind === 'impact',
    );
    expect(impacts).toEqual([
      {
        on: { kind: 'marker', skill: 'a1', at: 0.2 },
        action: {
          kind: 'effect',
          effect: hgrpImpact('caster', 0.3),
          lifetime: { kind: 'window', until: 0.2 },
        },
      },
      {
        on: { kind: 'marker', skill: 'sk', at: 2 },
        action: {
          kind: 'effect',
          effect: hgrpImpact({ context: 'triggerpos' }, 2),
          lifetime: { kind: 'window', until: 2 },
        },
      },
      {
        on: { kind: 'marker', skill: 'sk', at: 61 / 30 },
        action: {
          kind: 'effect',
          effect: hgrpImpact({ context: 'triggerpos' }, 2),
          lifetime: { kind: 'window', until: 61 / 30 },
        },
      },
    ]);
  });

  it('launches what lies over the combo skill’s target, floats it weightless, and holds the ultimate’s place still', () => {
    const plan = hgrpCombatPlan(battle, {});
    const effects = (kind: string) =>
      plan.hooks.flatMap(({ on, action }) =>
        action.kind === 'effect' && action.effect.kind === kind ? [{ on, action }] : [],
      );
    // Thrown 2 m up against gravity alone, each thing its own way
    const [launch] = effects('kick').map(({ action }) => action);
    expect(launch).toMatchObject({
      effect: {
        area: { center: { context: 'triggerpos' }, radius: 3 },
        spread: 0.3,
        ballistic: true,
      },
    });
    const up = Math.sqrt(2 * 9.81 * 2);
    expect(
      launch.kind === 'effect' && launch.effect.kind === 'kick' && launch.effect.velocity[1],
    ).toBeCloseTo(up);
    const fields = effects('field');
    expect(fields.map(({ on }) => on.kind === 'marker' && on.skill)).toEqual([
      'sk',
      'sk',
      'sk',
      'sk',
      'cs',
      'ult',
    ]);
    const [lift, hold] = fields.slice(4).map(({ action }) => action);
    // Weightless for 3 s from where the launch would stop
    expect(lift).toMatchObject({
      effect: { law: { kind: 'uniform', acceleration: [0, 9.81, 0] }, rate: 0 },
      lifetime: { kind: 'seconds', seconds: 3 },
    });
    expect(lift.kind === 'effect' && lift.effect.kind === 'field' && lift.effect.delay).toBeCloseTo(
      up / 9.81,
    );
    expect(hold).toMatchObject({
      effect: { law: { kind: 'uniform', acceleration: [0, 0, 0] }, rate: 20 },
      lifetime: { kind: 'seconds', seconds: 6 },
    });
    // The ultimate does not hit the ground
    expect(
      hgrpCombatPlan(battle, {}).hooks.some(
        ({ action }) => action.kind === 'effect' && action.effect.kind === 'impact',
      ),
    ).toBe(false);
  });

  it('lays no skill effect for a character the table does not list', () => {
    const hooks = hgrpCombatPlan({ ...battle, templateId: 'chr_test' }, {}).hooks;
    expect(
      hooks.some(
        ({ action }) => action.kind === 'effect' && ['field', 'kick'].includes(action.effect.kind),
      ),
    ).toBe(false);
  });

  it('sweeps with the blade at each hit of an attack', () => {
    const swinging = {
      ...battle,
      skills: {
        ...battle.skills,
        a1: skill(30, 10, [animation(0, 30, 'Attack01'), { kind: 'damage', start: 6, end: 9 }]),
      },
    } as unknown as HGRPBattle;
    const sweeps = hgrpCombatPlan(swinging, {}).hooks.filter(
      ({ action }) => action.kind === 'effect' && action.effect.kind === 'sweep',
    );
    expect(sweeps).toEqual([
      {
        on: { kind: 'marker', skill: 'a1', at: 0.2 },
        action: {
          kind: 'effect',
          effect: HGRP_SWEEP,
          lifetime: { kind: 'window', until: 0.3 },
        },
      },
    ]);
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
});
