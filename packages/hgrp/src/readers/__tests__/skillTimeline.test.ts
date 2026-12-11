import { describe, expect, it } from 'vitest';
import type { HGRPCondition, HGRPSkill, HGRPTimelineAction } from '../../formats/battle';
import { playedHGRPSkill } from '../skillTimeline';

const animation = (start: number, end: number, montage: string): HGRPTimelineAction => ({
  kind: 'animation',
  start,
  end,
  montage,
  blendDuration: 0,
  playbackSpeed: 1,
  startTime: 0,
});

const jump = (
  start: number,
  dest: number,
  conditions: HGRPCondition[] = [],
): HGRPTimelineAction => ({ kind: 'jump', start, end: start + 1, dest, conditions });

const skill = (actions: HGRPTimelineAction[], durationFrame: number, exclusiveFrame = 0) =>
  ({
    frameRate: 30,
    durationFrame,
    exclusiveFrame,
    blackboard: {},
    dummyAim: null,
    actions,
  }) as HGRPSkill;

describe('playedHGRPSkill', () => {
  // sweetpie's combo skill: three variants by distance, each jumping to the shared tail
  const variants = skill(
    [
      animation(0, 185, 'ComboSkill'),
      {
        kind: 'branch',
        start: 0,
        end: 0,
        conditions: [
          {
            kind: 'distance',
            from: { kind: 'source' },
            to: { kind: 'target' },
            distance: 3,
            lessThan: true,
            targetRadius: false,
            hittable: false,
          },
        ],
        then: [jump(0, 414)],
        else: [],
      },
      jump(184, 504),
      animation(185, 414, 'ComboSkill02'),
      jump(413, 504),
      animation(414, 544, 'ComboSkill03'),
    ],
    544,
    150,
  );

  it('plays the section no conditional jump leaves, then the tail', () => {
    const played = playedHGRPSkill(variants);
    expect(played.durationFrame).toBe(184 + 40);
    expect(played.exclusiveFrame).toBe(variants.exclusiveFrame);
    const animations = played.actions.filter((a) => a.kind === 'animation');
    expect(animations).toEqual([{ ...animation(0, 184, 'ComboSkill') }]);
    expect(played.actions.some((a) => a.kind === 'jump')).toBe(false);
  });

  it('places what starts after the jump target after the section played', () => {
    const played = playedHGRPSkill(
      skill([jump(10, 20), animation(0, 30, 'a'), animation(25, 30, 'b')], 30),
    );
    expect(played.durationFrame).toBe(20);
    expect(played.actions).toEqual([animation(0, 10, 'a'), animation(15, 20, 'b')]);
  });

  it('places the exclusive frame on the played timeline, as an action’s frame', () => {
    // ardelia's skill: two copies of its timeline, a jump playing the second
    const copies = skill(
      [animation(0, 189, 'a'), jump(33, 189), animation(189, 378, 'a')],
      378,
      239,
    );
    expect(playedHGRPSkill(copies).exclusiveFrame).toBe(33 + 239 - 189);
    // In a stretch the jump passes over: where the timeline goes on past it
    expect(playedHGRPSkill({ ...copies, exclusiveFrame: 100 }).exclusiveFrame).toBe(33);
  });

  it('leaves a timeline without jumps as it is', () => {
    const plain = skill([animation(0, 30, 'a')], 30);
    expect(playedHGRPSkill(plain)).toBe(plain);
  });
});
