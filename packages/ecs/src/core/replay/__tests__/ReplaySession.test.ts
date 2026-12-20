import { describe, expect, it } from 'vitest';
import type { InputAction } from '../input';
import { ReplaySession } from '../ReplaySession';

// A stand-in world: steps that advance a value by the step's delta, the inputs and a
// command changing it, a random draw per render step and an asynchronous channel
function runWorld(session: ReplaySession) {
  const state = { x: 0, speed: 1, draws: [] as number[], taken: 0 };
  session.setInputTarget((action) => {
    if (action.kind === 'move') state.speed = action.x;
  });
  session.defineCommand('double', () => (state.speed *= 2));
  session.defineChannel('async', () => Promise.resolve());
  return {
    state,
    logic(dt: number) {
      if (!session.admits()) return;
      session.beginStep('logic', dt);
      state.x += state.speed * dt;
    },
    render(dt: number, available = false) {
      if (!session.admits()) return;
      session.beginStep('render', dt);
      state.draws.push(session.random());
      if (session.arrived('async', available)) state.taken++;
      session.endRenderStep(Math.round(state.x * 1e6));
    },
  };
}

describe('ReplaySession', () => {
  it('plays a recorded run back to the same state', async () => {
    const recording = new ReplaySession();
    const recorded = runWorld(recording);
    recording.record({ scene: 'test' }, 42);
    recorded.logic(1 / 60);
    recorded.render(0.016, true);
    recording.input({ kind: 'move', x: 3, y: 0 } satisfies InputAction);
    recorded.state.speed = 3;
    recorded.logic(1 / 60);
    recording.command('double');
    recorded.render(0.017);
    recorded.logic(1 / 60);
    recorded.render(0.02, true);
    const log = recording.stopRecording();
    expect(log.start).toEqual({ scene: 'test' });

    const playing = new ReplaySession();
    const played = runWorld(playing);
    playing.play(log);
    for (let entry = playing.next(); entry; entry = playing.next()) {
      if (entry.k === 'input' || entry.k === 'command') {
        playing.deliver(entry);
      } else if (entry.k === 'logic') {
        await playing.drive(entry, async () => played.logic(entry.dt));
      } else {
        // Available or not, the log decides when the result is taken
        await playing.drive(entry, async () => played.render(entry.dt, false));
      }
    }
    expect(played.state).toEqual(recorded.state);
    expect(playing.divergence).toBeUndefined();
  });

  it('refuses the loop’s own steps while a log plays', () => {
    const session = new ReplaySession();
    session.play({ version: 1, seed: 1, start: undefined, entries: [] });
    expect(session.admits()).toBe(false);
    expect(session.takesDeviceInput).toBe(false);
  });

  it('reports the first render step whose fingerprint differs', async () => {
    const session = new ReplaySession();
    session.play({
      version: 1,
      seed: 1,
      start: undefined,
      entries: [
        { k: 'render', dt: 0.016, digest: 1 },
        { k: 'render', dt: 0.016, digest: 2 },
      ],
    });
    for (let entry = session.next(); entry; entry = session.next()) {
      if (entry.k !== 'render') continue;
      await session.drive(entry, async () => {
        session.beginStep('render', entry.dt);
        session.endRenderStep(1);
      });
    }
    expect(session.divergence).toEqual({ renderStep: 1, recorded: 2, played: 1 });
  });

  it('holds time and devices until a run starts', () => {
    const session = new ReplaySession();
    session.hold();
    expect(session.holding).toBe(true);
    expect(session.takesDeviceInput).toBe(false);
    session.record(undefined, 7);
    expect(session.holding).toBe(false);
    expect(session.takesDeviceInput).toBe(true);
  });

  it('draws the same numbers from the same seed', () => {
    const a = new ReplaySession();
    const b = new ReplaySession();
    a.record(undefined, 5);
    b.play({ version: 1, seed: 5, start: undefined, entries: [] });
    expect([a.random(), a.random()]).toEqual([b.random(), b.random()]);
  });
});
