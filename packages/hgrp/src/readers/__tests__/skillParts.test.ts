import { describe, expect, it } from 'vitest';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { HGRPBattle, HGRPEffect, HGRPSkillAction } from '../../formats/battle';
import { Skips } from '../context';
import { skillParts } from '../skillParts';

const OWNER = { kind: 'owner' } as const;
const model = {
  nodes: [{ name: 'body' }, { name: 'legs' }, { name: 'wings' }],
  instances: [{ node: 0 }, { node: 1 }, { node: 2 }],
} as unknown as GLTFModel;

const battleOf = (
  actions: HGRPSkillAction[],
  partBuffs: HGRPBattle['partBuffs'] = {},
): HGRPBattle =>
  ({
    modelParts: { 1: ['legs'], 2: ['wings'] },
    partBuffs,
    skills: { s: { frameRate: 30, actions } },
  }) as unknown as HGRPBattle;

const appear = { name: 'appear' } as HGRPEffect;
const leave = { name: 'leave' } as HGRPEffect;
const legsOn = {
  parts: [{ part: 1, show: true, revert: true, target: OWNER }],
  effects: [{ effect: appear, target: OWNER, source: OWNER }],
  seconds: null,
  then: ['legsLeft'],
};
const legsLeft = {
  parts: [{ part: 1, show: true, revert: true, target: OWNER }],
  effects: [{ effect: leave, target: OWNER, source: OWNER }],
  seconds: 0.4,
  then: [],
};

describe('skillParts', () => {
  it('rests a group as the opposite of what a held buff sets, lingering as its finish says', () => {
    const { parts, bySkill } = skillParts(
      battleOf([{ kind: 'createBuff', start: 0, end: 30, buffs: ['legsOn'], held: true }], {
        legsOn,
        legsLeft,
      }),
      ['s'],
      model,
    );
    expect(parts).toEqual([{ instances: [1], shown: false }]);
    expect(bySkill.get('s')).toEqual([{ start: 0, end: 1, part: 0, show: true, linger: 0.4 }]);
  });

  it("plays a held buff's effects while it holds, then those of the buff it leaves", () => {
    const { effects } = skillParts(
      battleOf([{ kind: 'createBuff', start: 0, end: 30, buffs: ['legsOn'], held: true }], {
        legsOn,
        legsLeft,
      }),
      ['s'],
      model,
    );
    expect(effects.get('s')).toEqual([
      { effect: appear, start: 0, end: 1 },
      { effect: leave, start: 1, end: 1.4 },
    ]);
  });

  it('takes a buff created only where the caster lacks one setting the same', () => {
    const { bySkill } = skillParts(
      battleOf(
        [
          {
            kind: 'branch',
            start: 0,
            end: 30,
            conditions: [
              {
                kind: 'buffStack',
                of: OWNER,
                buffs: ['legsOn'],
                tags: [],
                compare: 'ge',
                value: 1,
              },
            ],
            then: [],
            else: [{ kind: 'createBuff', start: 0, end: 30, buffs: ['legsOn'], held: true }],
          },
        ],
        { legsOn, legsLeft },
      ),
      ['s'],
      model,
    );
    expect(bySkill.get('s')).toHaveLength(1);
  });

  it('reads a hide on the timeline as a group that rests shown', () => {
    const { parts, bySkill } = skillParts(
      battleOf([
        {
          kind: 'showHide',
          start: 15,
          end: 45,
          what: 'modelPart',
          part: 2,
          show: false,
          revert: true,
          target: OWNER,
        },
      ]),
      ['s'],
      model,
    );
    expect(parts).toEqual([{ instances: [2], shown: true }]);
    expect(bySkill.get('s')).toEqual([{ start: 0.5, end: 1.5, part: 0, show: false, linger: 0 }]);
  });

  it('leaves out a group the file both shows and hides, and a buff that outlasts its action', () => {
    const skips = new Skips();
    const { parts, bySkill } = skillParts(
      battleOf(
        [
          { kind: 'createBuff', start: 0, end: 30, buffs: ['legsOn'], held: true },
          { kind: 'createBuff', start: 0, end: 30, buffs: ['wingsOn'], held: false },
        ],
        {
          legsOn,
          legsOff: {
            parts: [{ part: 1, show: false, revert: false, target: OWNER }],
            effects: [],
            seconds: null,
            then: [],
          },
          wingsOn: {
            parts: [{ part: 2, show: true, revert: true, target: OWNER }],
            effects: [],
            seconds: null,
            then: [],
          },
        },
      ),
      ['s'],
      model,
      skips,
    );
    expect(parts).toEqual([]);
    expect(bySkill.size).toBe(0);
    expect([...skips.counts.keys()].sort()).toEqual([
      'mesh group 1 is both shown and hidden',
      'mesh group buff that outlasts its action',
    ]);
  });
});
