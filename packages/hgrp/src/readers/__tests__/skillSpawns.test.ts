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

const read = (actions: HGRPTimelineAction[], abilityEntities = {}) => {
  const battle = {
    abilityEntities,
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

  it('keeps a target as it is or as the place it stands at, over what its key held', () => {
    const convert = (start: number, keeps: boolean, toPosition: boolean) =>
      ({
        kind: 'convertTarget',
        start,
        end: start,
        key: 'pos',
        from: { kind: 'target' },
        keeps,
        toPosition,
      }) as HGRPTimelineAction;
    const { spawns, skips } = read([
      find(0, 'pos', { kind: 'source' }, point),
      convert(11, false, true),
      convert(12, true, false),
      convert(13, false, false),
    ]);
    const keeps = spawns.bySkill.get('cast')!.slice(1);
    expect(keeps).toEqual([
      { kind: 'keep', start: 11 / 30, key: 'pos', from: 'target', placed: true },
      { kind: 'keep', start: 12 / 30, key: 'pos', from: 'target', placed: false },
    ]);
    expect(skips.counts.get('converted targets')).toBe(1);
  });

  it('dresses an entity kept under a key in what follows it, however the timeline lists them', () => {
    const wear = {
      kind: 'effect',
      start: 0,
      end: 15,
      effect: { name: 'hide', move: 'followTarget', release: { byAction: true } },
      target: { kind: 'context', key: 'double' },
      source: { kind: 'owner' },
    } as unknown as HGRPTimelineAction;
    const spawn = {
      kind: 'spawn',
      start: 0,
      end: 30,
      entity: 'double',
      skill: null,
      at: { kind: 'source' },
      mount: 'None',
      offset: [0, 0, 0],
      facing: { rotation: 'sourceForward' },
      rotationOffset: null,
      lifetime: 2,
      diesWithAction: true,
      keptAs: 'double',
    } as unknown as HGRPTimelineAction;
    const { spawns } = read([wear, spawn], {
      double: { lifetime: 3, move: 'controlledBySkill', follow: null, hasModel: false, tags: [] },
    });
    expect(spawns.bySkill.get('cast')).toMatchObject([
      { kind: 'entity', key: 'double', entity: { lifetime: 1 } },
      { kind: 'wear', start: 0, end: 0.5, effect: 'hide', on: { context: 'double' } },
    ]);
  });
});
