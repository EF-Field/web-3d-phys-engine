import { describe, expect, it } from 'vitest';
import { mat4 } from 'gl-matrix';
import type { SkillSlotChange } from '@ecs/components/combat/SkillSlotsComponent';
import type { HGRPAssetSet } from '../../assets/assetSet';
import type { HGRPBattle, HGRPMontage, HGRPSkill, HGRPSkillAction } from '../../formats/battle';
import { hgrpClipCasts, hgrpCombat, hgrpCombatCasts, hgrpCombatPlan } from '../combat';
import { loadHGRPSkillCameras, readSkillCameraDirectives } from '../skillCamera';
import {
  EffectActionReader,
  type EffectActionCfg,
  type EffectActionData,
  ROOT_MOUNTS,
  SELF_SOURCES,
  Skips,
  readSkillEffects,
} from '../effectActions';
import {
  HGRP_ATTACK_SWEEP,
  HGRP_IMPACT_PEAK,
  HGRP_LANDING_BLAST,
  hgrpImpactBlast,
} from '../propStrikes';

const montage = (clip: string, length: number, loop = false): HGRPMontage => ({
  kind: 'clip',
  clips: { main: { clip, folder: 'laevat', length, humanoid: true, loop } },
  transitionDuration: 0,
  fixedDuration: false,
  autoBlendOut: false,
  blendOutTime: 0,
  layerIndex: 0,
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
  withStep: false,
  blendDuration,
  blendOut: 0,
  duration: 0,
  playbackSpeed,
  startTime,
  exitToIdle: false,
});

const cache = (start: number, end: number, skillId: string): HGRPSkillAction => ({
  kind: 'comboCache',
  start,
  end,
  mappings: [{ cmdType: 0, skillId }],
});

const skill = (
  durationFrame: number,
  exclusiveFrame: number,
  actions: HGRPSkillAction[],
): HGRPSkill => ({
  frameRate: 30,
  durationFrame,
  exclusiveFrame,
  canMove: false,
  canCastInAir: false,
  characterReturnToIdle: true,
  dontInterruptCombo: undefined,
  blackboard: null,
  dummy: { canDummyCast: false, positionOffset: { x: 0, y: 0, z: 0 } },
  actions,
  otherActions: {},
  nestedEffects: 0,
});

// Shaped after laevat's attack1 / attack2 and normal skill, bounda's attack3 branch, and
// sweetpie's combo cache to another character's normal skill
const BATTLE = {
  bundle: {
    normalAttackList: ['a1', 'a2'],
    normalSkillId: 'sk',
    allNormalAttackId: ['a1', 'a2', 'a2_1'],
    allActiveSkillId: ['sk'],
    allPassiveSkillId: [],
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
      bundle: { normalAttackList: ['a1'] },
      montages: {},
    } as unknown as HGRPBattle;
    expect(() => hgrpCombat(broken, (clip) => clip.clip)).toThrow(/no montage Attack01/);
  });
});

const blackboard = (key: string, value: number) => ({
  key,
  valueDouble: value,
  valueStr: '',
  isDynamic: false,
});
const fixed = (value: number) => ({ useBlackboardKey: false, value, blackboardKey: '' });

// Shaped after liino's ultimate (a loop the player moves in, ended early by the skill key's end
// skill) and lizhiyan's (a finisher on the ultimate key while its field lives)
const ULT_BATTLE = {
  templateId: 'chr_test',
  bundle: {
    normalAttackList: ['a1'],
    normalSkillId: 'sk',
    ultimateSkillId: 'ult',
    comboSkillId: 'cs',
  },
  modes: [],
  modeBuffs: {},
  entityBlackboard: [],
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
          data: {
            duration: fixed(15),
            speedType: 0,
            speed: fixed(3),
            speedScale: fixed(1),
            faceToMoveDir: true,
            overrideRotateSpeed: true,
            rotateSpeed: fixed(180),
          },
        },
        {
          kind: 'listen',
          start: 30,
          end: 240,
          listeners: [
            {
              event: 9,
              conditions: [
                { type: 'CheckBuffStackNumAdvanced+Data', buffSettings: { buffIdList: ['ends'] } },
              ],
              actions: [{ kind: 'jump', start: 0, end: 0, dest: 255, conditions: [] }],
            },
          ],
        },
        { kind: 'allowNext', start: 30, end: 240, skills: ['sk_end'] },
      ]),
      blackboard: [blackboard('duration_aura', 60)],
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
          modeId: 'm',
          modeLayer: 0,
          overrideNormalAttackList: true,
          normalAttackList: ['a1'],
          overrideCmdMapping: false,
          cmdMapping: { _keyData: [], _valueData: [] },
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
          modeId: 'm',
          modeLayer: 0,
          overrideNormalAttackList: true,
          normalAttackList: ['a1'],
          overrideCmdMapping: false,
          cmdMapping: { _keyData: [], _valueData: [] },
        },
      ],
      modeBuffs: { ring: { modes: ['m'], lifeType: 1, duration: fixed(15) } },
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
      bundle: { ...ULT_BATTLE.bundle, allActiveSkillId: ['sk', 'sk_ult', 'ult'] },
      modes: [
        {
          modeId: 'm',
          modeLayer: 0,
          overrideNormalAttackList: false,
          normalAttackList: [],
          overrideCmdMapping: false,
          cmdMapping: { _keyData: [], _valueData: [] },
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
      bundle: { ...ULT_BATTLE.bundle, allActiveSkillId: ['ult'] },
      modes: [
        {
          modeId: 'm',
          modeLayer: 0,
          overrideNormalAttackList: true,
          normalAttackList: ['a1'],
          overrideCmdMapping: false,
          cmdMapping: { _keyData: [], _valueData: [] },
        },
      ],
      modeBuffs: { base: { modes: ['m'], lifeType: 0, duration: fixed(10) } },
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
      bundle: { ...ULT_BATTLE.bundle, allNormalAttackId: ['fa'], allActiveSkillId: ['sk', 'ult'] },
      modes: [
        {
          modeId: 'float',
          modeLayer: 'float',
          overrideNormalAttackList: true,
          normalAttackList: ['fa'],
          overrideCmdMapping: false,
          cmdMapping: { _keyData: [], _valueData: [] },
        },
      ],
      modeBuffs: { b: { modes: ['float'], lifeType: 1, duration: fixed(10) } },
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
                type: 'CheckBuffStackNumAdvanced+Data',
                buffSettings: { buffIdList: ['b'] },
                compareType: 4,
                value: fixed(0),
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
  const angle = (compare: number, value: number) => ({
    type: 'CompareFloat+Data',
    valueA: { useBlackboardKey: true, value: 0, blackboardKey: 'move_input_angle' },
    compare,
    valueB: fixed(value),
  });
  // LT 0, GT 2 as the enum table numbers them
  const sectioned = (name: string) =>
    skill(120, 999, [
      {
        kind: 'branch',
        start: 0,
        end: 3,
        conditions: [angle(2, -45), angle(0, 45)],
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
    enums: { CompareType: { LT: 0, LE: 1, GT: 2, GE: 3, Equals: 4 } },
    bundle: { ...BATTLE.bundle, normalAttackList: ['f1', 'f2'], allNormalAttackId: ['f1', 'f2'] },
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
      bundle: { ...battle.bundle, normalAttackList: ['a1'], allNormalAttackId: ['a1', 'f1', 'f2'] },
      modes: [
        {
          modeId: 'float',
          modeLayer: 'float',
          overrideNormalAttackList: true,
          normalAttackList: ['f1', 'f2'],
          overrideCmdMapping: true,
          cmdMapping: { _keyData: [0], _valueData: ['f1'] },
        },
      ],
      modeBuffs: { b: { modes: ['float'], lifeType: 1, duration: fixed(10) } },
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
    bundle: { ...ULT_BATTLE.bundle, plungingAttackStartId: 'pl', plungingAttackEndId: 'pl_end' },
    plungingAttack: {
      startDuration: 0.6,
      endDuration: 2,
      enableOverridePlungingAttackDownSpeed: 1,
      overridePlungingAttackDownSpeed: 20,
    },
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
    const plain = { ...battle, plungingAttack: null } as unknown as HGRPBattle;
    expect(hgrpCombatPlan(plain, {}).plunge?.dive).toEqual({});
  });
  it('lands in a blast at each hit of the end skill', () => {
    const landing = {
      ...battle,
      skills: {
        ...battle.skills,
        pl_end: skill(90, 20, [animation(0, 90, 'Attack02'), { kind: 'damage', start: 0, end: 5 }]),
      },
    } as unknown as HGRPBattle;
    const blasts = hgrpCombatPlan(landing, {}).hooks.filter(
      ({ action }) => action.kind === 'strike' && action.effect.kind === 'blast',
    );
    expect(blasts).toEqual([
      {
        on: { kind: 'marker', skill: 'pl_end', at: 0 },
        action: {
          kind: 'strike',
          effect: HGRP_LANDING_BLAST,
          lifetime: { kind: 'window', until: 5 / 30 },
        },
      },
    ]);
  });
});

describe('prop strikes', () => {
  // The aglina entry of HGRP_PROP_STRIKES: a pull at each hit of the skill key's skill, as far as
  // its blackboard `radius` reaches
  const battle = {
    ...ULT_BATTLE,
    templateId: 'chr_0013_aglina',
    skills: {
      ...ULT_BATTLE.skills,
      sk: {
        ...skill(120, 30, [
          animation(0, 120, 'Skill01'),
          { kind: 'damage', start: 30, end: 33 },
          { kind: 'damage', start: 60, end: 60 },
        ]),
        // A reach the run time widens: its authored value
        blackboard: [{ ...blackboard('radius', 5), isDynamic: true }],
      },
    },
  } as unknown as HGRPBattle;

  it('opens a pull at each hit of the skill, for as long as the hit lasts', () => {
    const strikes = hgrpCombatPlan(battle, {}).hooks.filter(
      ({ action }) => action.kind === 'strike',
    );
    expect(strikes).toEqual([
      {
        on: { kind: 'marker', skill: 'sk', at: 1 },
        action: {
          kind: 'strike',
          effect: { kind: 'pull', radius: 5, share: 0.85, flight: 0.45, center: 'spawned' },
          lifetime: { kind: 'window', until: 1.1 },
        },
      },
      {
        on: { kind: 'marker', skill: 'sk', at: 2 },
        action: {
          kind: 'strike',
          effect: { kind: 'pull', radius: 5, share: 0.85, flight: 0.45, center: 'spawned' },
          lifetime: { kind: 'window', until: 2 },
        },
      },
    ]);
  });

  it('blasts at each impact as hard as it shakes the camera, out to the skill’s reach, where it lands', () => {
    const impulse = (start: number, amplitude: number): HGRPSkillAction => ({
      kind: 'cameraImpulse',
      start,
      end: start,
      amplitude,
      frequency: 1,
      duration: 0.2,
      signal: 'shake',
      radius: 100,
      mountPoint: 0,
      offset: { x: 0, y: 0, z: 0 },
    });
    // The slam's hit searches around the point the cast keeps as `triggerpos`
    const selector = {
      kind: 'findTarget',
      start: 60,
      end: 61,
      data: { center: 4, centerContextKey: 'triggerpos' },
    };
    const shaking = {
      ...battle,
      templateId: 'chr_test',
      enums: { ...battle.enums, ActionTargetType: { ActionSource: 0, ContextTarget: 4 } },
      skills: {
        ...battle.skills,
        // An attack's hit that shakes lightly, a skill's slam that shakes hard
        a1: skill(30, 10, [animation(0, 30, 'Attack01'), impulse(6, -0.04)]),
        sk: {
          ...battle.skills.sk,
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
    const blasts = hgrpCombatPlan(shaking, {}).hooks.filter(
      ({ action }) => action.kind === 'strike' && action.effect.kind === 'blast',
    );
    expect(blasts).toEqual([
      {
        on: { kind: 'marker', skill: 'a1', at: 0.2 },
        action: {
          kind: 'strike',
          effect: hgrpImpactBlast(-0.04, HGRP_LANDING_BLAST.reach),
          lifetime: { kind: 'window', until: 0.2 },
        },
      },
      {
        on: { kind: 'marker', skill: 'sk', at: 2 },
        action: {
          kind: 'strike',
          effect: hgrpImpactBlast(0.4, 5, { context: 'triggerpos' }),
          lifetime: { kind: 'window', until: 2 },
        },
      },
      {
        on: { kind: 'marker', skill: 'sk', at: 61 / 30 },
        action: {
          kind: 'strike',
          effect: hgrpImpactBlast(0.1, 5, { context: 'triggerpos' }),
          lifetime: { kind: 'window', until: 61 / 30 },
        },
      },
    ]);
    expect(hgrpImpactBlast(-0.04, 1)).toMatchObject({ peak: HGRP_IMPACT_PEAK * 0.04 });
  });

  it('pulls nothing for a character the table does not list', () => {
    const hooks = hgrpCombatPlan({ ...battle, templateId: 'chr_test' }, {}).hooks;
    expect(hooks.some(({ action }) => action.kind === 'strike')).toBe(false);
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
      ({ action }) => action.kind === 'strike' && action.effect.kind === 'sweep',
    );
    expect(sweeps).toEqual([
      {
        on: { kind: 'marker', skill: 'a1', at: 0.2 },
        action: {
          kind: 'strike',
          effect: HGRP_ATTACK_SWEEP,
          lifetime: { kind: 'window', until: 0.3 },
        },
      },
    ]);
  });
});

describe('EffectActionReader & readSkillEffects', () => {
  const ENUMS: Record<string, Record<string, number>> = {
    TargetSource: {
      Source: 0,
      Owner: 1,
      MainCharacter: 2,
      Target: 3,
      Context: 4,
      InstantSearch: 5,
    },
    ActionTargetType: {
      InputTarget: 0,
      ContextTarget: 1,
      ActionSource: 2,
    },
    BattleEffectType: {
      Normal: 0,
      WeaponVfx: 1,
    },
    EffectMoveType: {
      Stationary: 0,
      FollowTarget: 1,
      FollowSource: 2,
      FollowCamera: 3,
      FollowSlot: 4,
    },
    OffsetDir: {
      Self: 0,
      Source: 1,
      Target: 2,
    },
    EffectRotType: {
      Stationary: 0,
      FollowTarget: 1,
    },
    EffectDirectionType: {
      World: 0,
      Source: 1,
      Target: 2,
      SourceToTarget: 3,
      TargetToSource: 4,
      CameraForward: 5,
    },
    MountPoint: {
      None: 0,
      ModelRoot: 1,
    },
    CompareType: {
      Equals: 0,
      GT: 1,
    },
  };

  const baseCfg = (overrides: Partial<EffectActionCfg> = {}): EffectActionCfg => ({
    effectName: 'prefab_fx',
    fxType: 0,
    moveType: 0,
    mountPoint: 0,
    useWeaponMountPoint: false,
    rotType: 0,
    rotMountPoint: 0,
    rotUseWeaponMountPoint: false,
    directionRef: 1,
    revertDir: false,
    useTargetRotation: false,
    positionOffset: { x: 0, y: 0, z: 0 },
    usePositionOffsetBB: false,
    offsetDir: 0,
    offsetDirRevert: false,
    selfRotation: { x: 0, y: 0, z: 0 },
    useSelfRotationBB: false,
    scale: { x: 1, y: 1, z: 1 },
    useScaleBB: false,
    grounded: false,
    followGrounded: false,
    useCameraViewportAnchor: false,
    releaseByAction: true,
    interruptTime: 0.2,
    unpackFollowTargetOnRelease: false,
    unpackFollowTargetRotOnRelease: false,
    unpackPosDelayFrame: 0,
    unpackRotDelayFrame: 0,
    ...overrides,
  });

  const effectAction = (
    start: number,
    end: number,
    effect: string,
    cfgOverrides: Partial<EffectActionCfg> = {},
    targetOverrides: Partial<EffectActionData['targetSettings']> = {},
  ): HGRPSkillAction => ({
    kind: 'effect',
    start,
    end,
    effect,
    data: {
      targetSettings: { targetSource: 0, ...targetOverrides },
      effectSource: { targetSource: 0 },
      effectActionCfg: baseCfg({ effectName: effect, ...cfgOverrides }),
    },
  });

  const fxBattle = {
    ...BATTLE,
    enums: ENUMS,
    effects: {
      prefab_fx: { prefab: 'effects/prefab_fx.vfx.json' },
      entity_fx: { entityVfx: 'dissolve_glow' },
    },
  } as unknown as HGRPBattle;

  it('un-skips entityVfxAction, FollowCamera, FollowSlot, weapon mounts, and nonSelfTarget', () => {
    const skips = new Skips();
    const reader = new EffectActionReader(fxBattle, ROOT_MOUNTS, SELF_SOURCES.character, skips);

    // 1. Self entityVfxAction
    const selfVfx = reader.read(
      effectAction(0, 15, 'entity_fx') as Extract<HGRPSkillAction, { kind: 'effect' }>,
      30,
    );
    expect(selfVfx).toEqual({
      kind: 'entityVfx',
      effect: 'dissolve_glow',
      start: 0,
      end: 0.5,
      release: {
        byAction: true,
        interruptTime: 0.2,
        unpackPosition: false,
        unpackRotation: false,
      },
    });

    // 2. Non-self entityVfxAction retains target tag so SkillEffectSystem guards against casting on host
    const targetVfx = reader.read(
      effectAction(0, 15, 'entity_fx', {}, { targetSource: 3 }) as Extract<
        HGRPSkillAction,
        { kind: 'effect' }
      >,
      30,
    );
    expect(targetVfx).toMatchObject({ kind: 'entityVfx', effect: 'dissolve_glow', target: 'target' });

    // 3. FollowCamera
    const camFx = reader.read(
      effectAction(3, 18, 'prefab_fx', { moveType: 3 }) as Extract<
        HGRPSkillAction,
        { kind: 'effect' }
      >,
      30,
    );
    expect(camFx).toMatchObject({
      effect: 'prefab_fx',
      placement: {
        follow: true,
        mountRef: { kind: 'camera' },
        rotation: 'rotationMount',
        rotationMountRef: { kind: 'camera' },
        direction: 'camera',
      },
    });

    // 4. FollowSlot
    const slotFx = reader.read(
      effectAction(0, 10, 'prefab_fx', { moveType: 4 }) as Extract<
        HGRPSkillAction,
        { kind: 'effect' }
      >,
      30,
    );
    expect(slotFx).toMatchObject({
      effect: 'prefab_fx',
      placement: { follow: true },
    });

    // 5. Weapon mount & rotation mount
    const weaponFx = reader.read(
      effectAction(0, 12, 'prefab_fx', {
        moveType: 2,
        useWeaponMountPoint: true,
        weaponIndex: 1,
        weaponMountPoint: 100,
        rotType: 1,
        rotUseWeaponMountPoint: true,
        rotWeaponIndex: 1,
        rotWeaponMountPoint: 1,
      }) as Extract<HGRPSkillAction, { kind: 'effect' }>,
      30,
    );
    expect(weaponFx).toMatchObject({
      effect: 'prefab_fx',
      placement: {
        follow: true,
        mountRef: { kind: 'weapon', weaponIndex: 1, mountPoint: 100 },
        rotation: 'rotationMount',
        rotationMountRef: { kind: 'weapon', weaponIndex: 1, mountPoint: 1 },
      },
    });

    // 6. InstantSearch with FixedPointFinder, Context, & SourceToTarget direction
    const searchFx = reader.read(
      effectAction(
        6,
        24,
        'prefab_fx',
        { moveType: 0, directionRef: 3 },
        {
          targetSource: 5,
          centerType: 1,
          centerContextKey: 'AimCtx',
          centerToGround: true,
          selectorData: {
            finderData: {
              $type: 'Beyond.Gameplay.Core.FixedPointFinder',
              positionOffset: { x: 1, y: 0, z: 3 },
            },
          },
        },
      ) as Extract<HGRPSkillAction, { kind: 'effect' }>,
      30,
    );
    expect(searchFx).toMatchObject({
      effect: 'prefab_fx',
      placement: {
        follow: false,
        mountRef: {
          kind: 'target',
          anchor: { context: 'AimCtx' },
          finderOffset: new Float32Array([-1, 0, 3]),
          grounded: true,
        },
        direction: 'sourceToTarget',
      },
    });
    expect(skips.counts.size).toBe(0);
  });

  it('traverses nested branch EffectActions for character and spawned hosts', () => {
    const readerChar = new EffectActionReader(fxBattle, ROOT_MOUNTS, SELF_SOURCES.character);
    const readerSpawned = new EffectActionReader(fxBattle, ROOT_MOUNTS, SELF_SOURCES.spawned);

    const elseOwnerAction: HGRPSkillAction = {
      kind: 'effect',
      start: 15,
      end: 30,
      effect: 'entity_fx',
      data: {
        targetSettings: { targetSource: 1 },
        effectSource: { targetSource: 1 },
        effectActionCfg: baseCfg({ effectName: 'entity_fx' }),
      },
    };
    const dynCamAction: HGRPSkillAction = {
      kind: 'effect',
      start: 30,
      end: 45,
      effect: 'prefab_fx',
      data: {
        targetSettings: { targetSource: 1 },
        effectSource: { targetSource: 1 },
        effectActionCfg: baseCfg({ effectName: 'prefab_fx', moveType: 3 }),
      },
    };

    const branchedSkill: HGRPSkill = {
      ...skill(60, 10, [
        {
          kind: 'branch',
          start: 0,
          end: 60,
          conditions: [{ type: 'CheckMainCharacterCondition+Data', checkTarget: { targetSource: 1 } }],
          then: [effectAction(0, 15, 'prefab_fx')],
          else: [elseOwnerAction],
        },
        {
          kind: 'branch',
          start: 0,
          end: 60,
          conditions: [
            {
              type: 'CompareFloat+Data',
              valueA: { useBlackboardKey: true, value: 0, blackboardKey: 'dyn' },
              valueB: { useBlackboardKey: false, value: 1 },
              compare: 0,
            },
          ],
          then: [],
          else: [dynCamAction],
        },
      ]),
      blackboard: [{ key: 'dyn', valueDouble: 0, isDynamic: true }],
    };

    // Character host evaluates CheckMainCharacterCondition(Owner) -> true (then); empty primary then falls back to else
    const charEffects = readSkillEffects(fxBattle, branchedSkill, readerChar, 'character');
    expect(charEffects).toHaveLength(2);
    expect(charEffects[0]).toMatchObject({ effect: 'prefab_fx', start: 0, end: 0.5 });
    expect(charEffects[1]).toMatchObject({
      effect: 'prefab_fx',
      start: 1,
      placement: { mountRef: { kind: 'camera' } },
    });

    // Spawned host evaluates CheckMainCharacterCondition(Owner) -> false (else -> Owner entity_fx)
    const spawnedEffects = readSkillEffects(fxBattle, branchedSkill, readerSpawned, 'spawned');
    expect(spawnedEffects).toHaveLength(2);
    expect(spawnedEffects[0]).toMatchObject({
      kind: 'entityVfx',
      effect: 'dissolve_glow',
      start: 0.5,
      end: 1,
    });
    expect(spawnedEffects[1]).toMatchObject({
      effect: 'prefab_fx',
      start: 1,
      placement: { mountRef: { kind: 'camera' } },
    });
  });
});

describe('skillCamera flags & otherActions', () => {
  it('reads AnimatedCameraAction flags (easeIn, hideAllRendererEffect, pitch/zoom inherit) and directives', async () => {
    const camTrack = {
      schemaVersion: 1,
      clip: 'ult_cam',
      sampleRate: 30,
      frameCount: 2,
      position: [0, 1, 3, 0, 1, 2],
      rotation: [0, 0, 0, 1, 0, 0, 0, 1],
      fov: [45, 35],
    };
    const camBattle = {
      ...BATTLE,
      cameras: {
        UltCam: { clip: 'ult_cam', track: 'cameras/ult_cam.json' },
      },
      skills: {
        ult: {
          ...skill(90, 90, [
            {
              kind: 'camera',
              start: 0,
              end: 60,
              key: 'UltCam',
              data: {
                duration: 2,
                easeIn: true,
                easeInTime: 0.25,
                easeOut: true,
                easeOutTime: 0.5,
                followPosition: true,
                followRotation: true,
                hideAllRendererEffect: true,
                affectedByTimeScale: true,
                horizontalInheritType: 2,
                outRelativeHorizontalAngle: 30,
                verticalInheritType: 2,
                outVerticalValue: 0.65,
                zoomScaleInheritType: 2,
                outZoomScale: 0.8,
              },
            },
            {
              kind: 'cameraImpulse',
              start: 15,
              end: 21,
              amplitude: 0.5,
              frequency: 2,
              duration: 0.3,
              signal: 'shake',
              radius: 50,
              mountPoint: 0,
              offset: { x: 1, y: 2, z: 3 },
            },
          ]),
          otherActions: {
            'CameraImpulseAction+CameraImpulseActionData': 1,
            'HitStopAction+Data': [
              { start: 6, end: 12, data: { timeScale: 0.05, onlySelf: true } },
            ],
            'TimeDilationAction+Data': [
              { start: 12, end: 27, data: { timeScale: 0.5, affectWorld: true } },
            ],
            'UltimateTimeAction+Data': [
              { start: 0, end: 45, data: { timeScale: 0.1 } },
            ],
            'ShowHideActorAction+ShowHideActorData': [
              { start: 15, end: 30, data: { isShow: false } },
            ],
          },
        },
      },
    } as unknown as HGRPBattle;

    const assets = {
      file: (p: string) => p === 'aglina/cameras/ult_cam.json',
      json: async () => camTrack,
    } as unknown as HGRPAssetSet;

    const loaded = await loadHGRPSkillCameras(assets, 'aglina', camBattle, ['ult'], {
      node: 0,
      local: mat4.create(),
    });
    const [cam] = loaded.bySkill.get('ult')!;
    expect(cam).toMatchObject({
      start: 0,
      duration: 2,
      easeIn: 0.25,
      easeOut: 0.5,
      hideAllRendererEffect: true,
      affectedByTimeScale: true,
      yaw: { kind: 'custom', degrees: 30 },
      pitch: { kind: 'custom', value: 0.65 },
      zoom: { kind: 'custom', scale: 0.8 },
    });

    expect(loaded.impulses.get('ult')).toEqual([
      { start: 0.5, duration: 0.3, amplitude: 0.5, frequency: 2, radius: 50, offset: [-1, 2, 3] },
    ]);
    expect(loaded.timeScales.get('ult')).toEqual([
      { kind: 'hitStop', start: 0.2, end: 0.4, timeScale: 0.05, scope: 'host', affectSelf: true },
      { kind: 'timeDilation', start: 0.4, end: 0.9, timeScale: 0.5, scope: 'world', affectSelf: true },
      { kind: 'ultimateTime', start: 0, end: 1.5, timeScale: 0.1, scope: 'world', affectSelf: false },
    ]);
    expect(loaded.actorVisibilities.get('ult')).toEqual([{ start: 0.5, end: 1, visible: false }]);

    // Numeric-only otherActions counts from existing battle.json files produce empty directive maps cleanly.
    const countsOnly = readSkillCameraDirectives(BATTLE, ['a1', 'sk']);
    expect(countsOnly.impulses.size).toBe(0);
    expect(countsOnly.timeScales.size).toBe(0);
    expect(countsOnly.actorVisibilities.size).toBe(0);
  });
});
