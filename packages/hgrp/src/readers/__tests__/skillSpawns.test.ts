import { describe, expect, it } from 'vitest';
import type {
  HGRPBattle,
  HGRPFinder,
  HGRPPlainTarget,
  HGRPTimelineAction,
} from '../../formats/battle';
import { resolveHGRPSkillSpawns } from '../skillSpawns';

const find = (
  start: number,
  key: string,
  center: HGRPPlainTarget,
  finder: HGRPFinder,
): HGRPTimelineAction =>
  ({
    kind: 'findTarget',
    start,
    end: start + 1,
    key,
    search: {
      center,
      centerMount: null,
      centerToGround: false,
      owner: { kind: 'owner' },
      target: { kind: 'source' },
      direction: {
        type: 'sourceForward',
        between: null,
        betweenMounts: false,
        invert: false,
        clampToXZ: false,
      },
      finder,
      validators: [],
      postProcessors: [],
    },
  }) as HGRPTimelineAction;

const point: HGRPFinder = {
  kind: 'fixedPoint',
  offset: [0, 0, 1],
  rotation: [0, 0, 0, 1],
  snapToNavmesh: false,
};

const read = (actions: HGRPTimelineAction[]) => {
  const battle = {
    skills: {
      cast: {
        frameRate: 30,
        durationFrame: 30,
        exclusiveFrame: 0,
        blackboard: {},
        dummyAim: null,
        actions,
      },
    },
  } as unknown as HGRPBattle;
  const root = { node: 0, local: new Float32Array(16) };
  return resolveHGRPSkillSpawns(battle, ['cast'], { root, mount: () => root }, new Map());
};

describe('skill spawn contexts', () => {
  it('leaves out what stands on a context only a left-out search fills', () => {
    const { spawns, skips } = read([
      find(0, 'enemy', { kind: 'source' }, { kind: 'other', name: 'Unknown' }),
      find(1, 'near-enemy', { kind: 'context', key: 'enemy' }, point),
      find(2, 'beside-near', { kind: 'context', key: 'near-enemy' }, point),
      find(3, 'ahead', { kind: 'source' }, point),
      find(4, 'beyond', { kind: 'context', key: 'ahead' }, point),
    ]);
    const keys = spawns.bySkill.get('cast')!.map((action) => action.kind === 'find' && action.key);
    expect(keys).toEqual(['ahead', 'beyond']);
    expect(skips.counts.get('stands on a context no read action of its cast fills')).toBe(2);
  });
});
