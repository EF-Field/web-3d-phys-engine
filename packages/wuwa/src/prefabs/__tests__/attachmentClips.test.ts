import type { AnimationClip } from '@animation/clip/types';
import { AnimGraphInstance, compileAnimGraph } from '@animation/graph/program';
import { describe, expect, it } from 'vitest';
import type { WuwaAttachment, WuwaOwnPlay } from '../../formats/preset';
import {
  WUWA_ATTACKING,
  wuwaAttackClips,
  wuwaFollowTracks,
  wuwaPlayedRows,
  wuwaPlaysClips,
  wuwaRestGraph,
} from '../attachmentClips';

const play = (...names: (string | null)[]): WuwaOwnPlay => ({
  segments: names.map((clip) => ({ clip })),
});
const row = (name: string, category?: string) => ({
  name,
  file: `${name}.glb`,
  duration: 2,
  ...(category ? { browse: { category } } : {}),
});
const attachment = (over: Partial<WuwaAttachment>): WuwaAttachment => ({
  id: 'weapon0',
  kind: 'weapon',
  mesh: 'R5Knife',
  model: '_attachments/R5Knife/R5Knife.glb',
  preset: '_attachments/R5Knife/preset.json',
  clips: '_attachments/R5Knife/clips/index.json',
  skinned: false,
  shown: false,
  ...over,
});
const ROWS = ['Closed', 'Open', 'Closing', 'A', 'B'].map((name) => row(name));

const clips = (name: string) => ({ name, duration: 2 }) as AnimationClip;

function run(carried: WuwaAttachment) {
  const graph = new AnimGraphInstance(compileAnimGraph(wuwaRestGraph(carried, ROWS)!));
  return (seconds: number, attacking?: boolean) => {
    if (attacking !== undefined) graph.set(WUWA_ATTACKING, attacking);
    graph.advance(seconds, clips);
    return graph.current(clips)?.clip.name;
  };
}

describe('wuwaRestGraph', () => {
  it('keeps a weapon closed until an attack, and closes it once after', () => {
    const rest = play('Closed');
    const step = run(
      attachment({
        motion: {
          rest,
          states: { CloseHold: rest, OpenHold: play('Open'), Open2Close: play('Closing') },
        },
      }),
    );
    expect(step(5)).toBe('Closed');
    expect(step(0.1, true)).toBe('Open');
    expect(step(5)).toBe('Open');
    expect(step(0.1, false)).toBe('Closing');
    expect(step(1)).toBe('Closing');
    expect(step(1)).toBe('Closed');
    // An attack cuts the closing short
    step(0.1, true);
    step(0.1, false);
    expect(step(0.1, true)).toBe('Open');
  });

  it('knows the states under their Device names, and just closes where closing moves nothing', () => {
    const rest = play('Closed');
    const step = run(
      attachment({
        motion: { rest, states: { Close_Loop: rest, OpenFire: play('Open'), Close: play(null) } },
      }),
    );
    expect(step(0.1, true)).toBe('Open');
    expect(step(0.1, false)).toBe('Closed');
  });

  it('plays the segments of a composite in a row, over and over', () => {
    const segments = [
      { clip: 'A', loops: 2 },
      { clip: 'B', start: 4 },
    ];
    const step = run(attachment({ motion: { rest: { segments } } }));
    expect([step(1), step(2), step(1.5), step(2)]).toEqual(['A', 'A', 'B', 'A']);
  });

  it('is the bind pose for a clip that moves nothing, and without one at all', () => {
    expect(run(attachment({ motion: { rest: play(null) } }))(1)).toBeUndefined();
    expect(wuwaRestGraph(attachment({ motion: { byBodyAnim: {} } }), ROWS)).toBeUndefined();
  });
});

describe('wuwaFollowTracks', () => {
  it('goes by the clip of the carrier, and loads only what is played', () => {
    const prop = attachment({
      motion: { rest: play('A'), byBodyAnim: { Stand2: play('B'), Walk: play(null) } },
    });
    const tracks = wuwaFollowTracks(prop, ROWS);
    expect(tracks.get('Stand2')).toEqual({
      segments: [{ clip: 'B', start: 0, clipStart: 0, clipEnd: 2, rate: 1, loops: 1 }],
    });
    expect(tracks.get('Walk')!.segments[0].clip).toBeUndefined();
    const played = wuwaPlayedRows(ROWS, wuwaRestGraph(prop, ROWS), tracks);
    expect(played.map(({ name }) => name)).toEqual(['A', 'B']);
  });

  it("starts an effect's own animation where the effect starts", () => {
    const effect = {
      ...attachment({}),
      plays: [
        { clip: 'Ui_Start', start: 1.5, own: play('A') },
        { clip: 'Ui_End', start: 0 },
      ],
    };
    const tracks = wuwaFollowTracks(effect, ROWS);
    expect([...tracks.keys()]).toEqual(['Ui_Start']);
    expect(tracks.get('Ui_Start')).toMatchObject({ from: 1.5, segments: [{ clip: 'A' }] });
  });
});

it('plays nothing on a mesh posed with its carrier, or with no clips or motion', () => {
  const motion = { rest: play('A') };
  expect(wuwaPlaysClips(attachment({ motion }))).toBe(true);
  expect(wuwaPlaysClips(attachment({ motion, skinned: true }))).toBe(false);
  expect(wuwaPlaysClips(attachment({ motion, clips: undefined }))).toBe(false);
  expect(wuwaPlaysClips(attachment({}))).toBe(false);
});

it('opens weapons for the battle clips only', () => {
  const rows = [row('Stand2', 'movement'), row('Attack01', 'battle'), row('Old')];
  expect([...wuwaAttackClips(rows)]).toEqual(['Attack01']);
});
