import { describe, expect, it } from 'vitest';
import { createAirGrid } from '../../air/air';
import { STANDARD_CONTENT } from '../../content/standard';
import { compileRules } from '../../core/rules';
import { PROP_CALL, PROP_CALL_FLOATS, type ReactionInput } from '../protocol';
import { RemoteReactions } from '../remote';
import type { AirStepper, ReactionScene } from '../types';

const rules = compileRules(STANDARD_CONTENT);
const LEAF = { parts: [{ substance: 'wood', mass: 1e-3 }], area: 8e-3 };

describe('reactions on another thread that answer late', () => {
  it('hand over one place and one heat of a prop, however long they waited', async () => {
    const inputs: ReactionInput[] = [];
    const link = {
      run: (input: ReactionInput) => {
        inputs.push(input);
        return new Promise<never>(() => undefined);
      },
      release: () => undefined,
    };
    const reactions = new RemoteReactions(async () => link);
    const air = createAirGrid(rules, {
      size: [4, 4, 4],
      cellSize: 0.25,
      open: { sides: true, top: true },
      atmosphere: { temperature: 293.15, pressure: 101325, composition: { oxygen: 1 } },
      shared: true,
    });
    const stepper = {
      owed: 0,
      setForces: () => undefined,
      watch: () => undefined,
      takeDrawn: () => new Map(),
      takeExchanged: () => new Map(),
    } as unknown as AirStepper;
    const scene = {
      rules,
      air,
      pushes: [],
      timeScale: 1,
      paused: false,
      simulatedAir: () => stepper,
    } as unknown as ReactionScene;
    const props = reactions.props('leaves', rules, [LEAF]);
    expect(props.listening).toBe(false);
    props.enter(0, 0, 1);
    for (let frame = 0; frame < 500; frame++) {
      props.place(0, frame, 0, 0, 0.1, 0.1, 0.1);
      props.heat(0, 1500, 60, 1 / 64);
    }
    // Gone and back: what was said before it left is not what it comes back to
    props.park(0);
    props.enter(0, 0, 1);
    props.place(0, -1, 0, 0, 0.1, 0.1, 0.1);
    reactions.update(scene, [], undefined, 1 / 60);
    await Promise.resolve();
    expect(props.listening).toBe(true);
    reactions.update(scene, [], undefined, 1 / 60);
    expect(props.listening).toBe(false);
    const [{ calls, count }] = inputs[0].fields;
    const said = Array.from({ length: count }, (_, k) => [
      ...calls.subarray(k * PROP_CALL_FLOATS, k * PROP_CALL_FLOATS + 5),
    ]);
    expect(said).toEqual([
      [PROP_CALL.enter, 0, 0, 1, 0],
      [PROP_CALL.place, 0, 499, 0, 0],
      [PROP_CALL.heat, 0, 1500, 60, 500 / 64],
      [PROP_CALL.park, 0, 0, 0, 0],
      [PROP_CALL.enter, 0, 0, 1, 0],
      [PROP_CALL.place, 0, -1, 0, 0],
    ]);
  });
});
