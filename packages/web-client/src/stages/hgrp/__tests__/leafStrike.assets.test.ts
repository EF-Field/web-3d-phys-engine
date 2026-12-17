import { describe, expect, it } from 'vitest';
import { setHGRPAir } from '../air';
import { exitHGRPControl } from '../control';
import { present, strikeStage, wait } from './strikeStage';

// A character's normal attacks into the leaves heaped at its feet, at the simple level of physics
// and at the simulated one: at either the blade and the body reach the leaves and move them. The
// two levels are different physics — the simple one lifts what is struck by a set speed, the
// simulated one hits it as a collision along the blade's way — so their counts are not held to
// each other. What the attacks throw up is counted as the most leaves moving at once
// (RigidPropsComponent.stats).
const ATTACKS = 4;
// Seconds: an attack's swing, and the leaves settling between rounds
const SWING = 0.7;
const SETTLE = 4;
// Runs of each level: one run's count varies by about a quarter with where each leaf landed
const ROUNDS = 2;

// What falls at the character's feet before the first round
const LEAVES = 3000;
const RADIUS = 2;

describe.skipIf(!present)('leaves under a character attacks', () => {
  it('moves leaves at either level of physics', async () => {
    const stage = await strikeStage({ leaves: LEAVES, radius: RADIUS });
    const { world } = stage;
    const moved = async (simulated: boolean) => {
      setHGRPAir(world, 'airMomentum', simulated);
      stage.home();
      await wait(SETTLE);
      let most = 0;
      for (let attack = 0; attack < ATTACKS; attack++) {
        most = Math.max(most, await stage.strike(SWING));
      }
      return most;
    };
    const simple: number[] = [];
    const simulated: number[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      simple.push(await moved(false));
      simulated.push(await moved(true));
    }
    exitHGRPControl(world);
    for (const count of [...simple, ...simulated]) expect(count).toBeGreaterThan(0);
  });
});
