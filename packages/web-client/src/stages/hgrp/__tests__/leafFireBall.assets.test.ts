import type { Input3DPress } from '@ecs/components/interaction/Input3DComponent';
import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { ReactivePropsComponent } from '@reaction/ecs/ReactivePropsComponent';
import { PROP_ROW } from '@reaction/world/props';
import { paramDefaults } from '@renderer/params/schema';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setHGRPAir } from '../air';
import { addHGRPAttractor, ATTRACTOR_PARAMS } from '../attractors';
import { setHGRPLeafFall } from '../leafFall';
import { lightHGRPFire } from '../props';
import { present, strikeStage, wait } from './strikeStage';

// A ball of leaves held in the air and set alight, under more leaves falling, while the character
// walks about and lets off everything it has: leaves pressed between hot and cold ones, burnt
// down to thin remnants, in an air that is pushed about and moved along with the character. Held
// to no error (the air starting over is one) and to every temperature being one matter can have.
const LEAVES = 9000;
const ROUNDS = 32;
const PRESSES: Input3DPress[] = [
  'click',
  'click',
  'skill',
  'click',
  'ultimate',
  'click',
  'comboSkill',
];
const WAYS = [
  [2.4, 0],
  [0, 2.4],
  [-2.4, 0],
  [0, -2.4],
];
// K: hotter than any flame of the set's matter in air. How cold a leaf gets is the air's to say: a
// blast leaves it thin and cold for a moment, and a thin leaf follows
const HOTTEST = 2600;

describe.skipIf(!present)('a ball of leaves on fire', () => {
  afterEach(() => vi.restoreAllMocks());

  it('burns under skills without a value going bad', async () => {
    const stage = await strikeStage({ leaves: LEAVES, radius: 2.5 });
    const { world } = stage;
    await setHGRPAir(world, 'airMomentum', true);
    await wait(2);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '));
    });
    // The field is laid anew with its capacity, and what reacts in it with it
    setHGRPLeafFall(world, 'capacity', LEAVES + 1000);
    const { air } = world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      .getComponent<ReactionMediumComponent>(ReactionMediumComponent.componentName);
    const props = world
      .getEntitiesWithComponents([ReactivePropsComponent])[0]
      .getComponent<ReactivePropsComponent>(ReactivePropsComponent.componentName);
    const light = () => lightHGRPFire(world, { fireRadius: 2.5, fireHeight: 3 });

    addHGRPAttractor(world, { ...paramDefaults(ATTRACTOR_PARAMS), height: 1.2 });
    setHGRPLeafFall(world, 'rate', 300);
    await wait(5);
    light();
    await wait(3);
    let burnt = 0;
    for (let round = 0; round < ROUNDS; round++) {
      if (round % 2 === 0) {
        stage.home();
        light();
      }
      const [dx, dz] = WAYS[round % WAYS.length];
      const walked = stage.walk(dx, dz, 0.8);
      for (let k = 0; k < 3; k++) {
        stage.press(PRESSES[(round * 3 + k) % PRESSES.length]);
        await wait(0.5);
      }
      await walked;
      if (round % 4 < 3) continue;
      const store = props.carriers!;
      let burning = 0;
      let coldest = Infinity;
      let hottest = 0;
      for (let row = 0; row < store.count * store.stride; row += store.stride) {
        const temperature = store.rows[row + PROP_ROW.temperature];
        expect(Number.isFinite(temperature), "a leaf's temperature").toBe(true);
        coldest = Math.min(coldest, temperature);
        hottest = Math.max(hottest, temperature);
        if (store.rows[row + PROP_ROW.power] > 0) burning++;
      }
      burnt = Math.max(burnt, burning);
      console.info(
        `[leafFireBall] round ${round + 1}: ${props.reacting.size} reacting, ${burning} burning, ` +
          `${coldest.toFixed(0)} to ${hottest.toFixed(0)} K`,
      );
      expect(errors).toEqual([]);
      expect(world.suspendedSystems).toEqual([]);
      expect(air!.temperature.findIndex((value) => !Number.isFinite(value))).toBe(-1);
      expect(coldest).toBeGreaterThan(0);
      expect(hottest).toBeLessThan(HOTTEST);
    }
    // How much of it burns goes by how far the character's moves blow the leaves apart
    expect(burnt).toBeGreaterThan(20);
  });
});
