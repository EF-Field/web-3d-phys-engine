import { ReactionMediumComponent } from '@reaction/ecs/ReactionMediumComponent';
import { ReactivePropsComponent } from '@reaction/ecs/ReactivePropsComponent';
import { PROP_ROW } from '@reaction/world/props';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setHGRPAir } from '../air';
import { lightHGRPFire } from '../props';
import { present, strikeStage, wait } from './strikeStage';

// Ten thousand leaves on fire under a character that strikes them: the whole of it as it runs
// in the page — the reactions and the props on their workers, the air on the GPU — for as long as
// a fire takes to go through them. What it is held to: nothing is reported as an error (a system
// that threw, a lost device, an air started over), everything stays a number within what wood
// burns at, the reactions keep answering, strikes keep moving leaves, and the logic tick stays
// within its budget. What each stretch measured is logged.
const LEAVES = 10_000;
const RADIUS = 2.5;
// Seconds of fire before the first strike, and of one attack
const ALONE = 12;
const SWING = 0.75;
const STRIKES = 24;
// ms, on a machine with nothing else to do: a tick that takes longer than a frame of it is dropped
// time. One in twenty may; none may take what stands out as a stall
const TICK = 1000 / 60;
const STALL = 150;
// K: hotter than any flame of the set's matter in air
const HOTTEST = 2600;

describe.skipIf(!present)('ten thousand leaves on fire', () => {
  afterEach(() => vi.restoreAllMocks());

  it('burn and are struck without a fault or a stall', async () => {
    const stage = await strikeStage({ leaves: LEAVES, radius: RADIUS });
    const { world } = stage;
    await setHGRPAir(world, 'airMomentum', true);
    await wait(2);
    const errors: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '));
    });
    const rejected = (event: PromiseRejectionEvent) => errors.push(String(event.reason));
    addEventListener('unhandledrejection', rejected);

    let ticks: number[] = [];
    const tick = world.updateLogic.bind(world);
    world.updateLogic = async (deltaTime) => {
      const start = performance.now();
      await tick(deltaTime);
      ticks.push(performance.now() - start);
    };
    const { air } = world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      .getComponent<ReactionMediumComponent>(ReactionMediumComponent.componentName);
    const props = world
      .getEntitiesWithComponents([ReactivePropsComponent])[0]
      .getComponent<ReactivePropsComponent>(ReactivePropsComponent.componentName);

    let answered = -1;
    let burnt = 0;
    const measure = (stretch: string, struck = 0) => {
      const sorted = ticks.sort((a, b) => a - b);
      ticks = [];
      const at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))];
      const store = props.carriers!;
      let burning = 0;
      let hottest = 0;
      for (let row = 0; row < store.count * store.stride; row += store.stride) {
        const temperature = store.rows[row + PROP_ROW.temperature];
        const power = store.rows[row + PROP_ROW.power];
        expect(Number.isFinite(temperature + power), `${stretch}: a leaf's state`).toBe(true);
        hottest = Math.max(hottest, temperature);
        if (power > 0) burning++;
      }
      burnt = Math.max(burnt, burning);
      const lost = air!.temperature.findIndex((value) => !Number.isFinite(value));
      console.info(
        `[leafFire] ${stretch}: tick p50 ${at(0.5).toFixed(1)} p95 ${at(0.95).toFixed(1)} ` +
          `max ${at(1).toFixed(0)} ms, ${props.reacting.size} reacting, ${burning} burning, ` +
          `hottest ${hottest.toFixed(0)} K, ${struck} leaves moved`,
      );
      expect(errors, stretch).toEqual([]);
      expect(world.suspendedSystems, stretch).toEqual([]);
      expect(lost, `${stretch}: an air cell's temperature`).toBe(-1);
      expect(hottest, stretch).toBeLessThan(HOTTEST);
      expect(store.reported, `${stretch}: the reactions answer`).toBeGreaterThan(answered);
      answered = store.reported;
      expect(at(1), `${stretch}: the longest tick`).toBeLessThan(STALL);
      expect(at(0.95), `${stretch}: the ticks`).toBeLessThan(TICK);
    };

    lightHGRPFire(world, { fireRadius: 1, fireHeight: 1 });
    for (let t = 0; t < ALONE; t += 4) {
      await wait(4);
      measure('burning');
    }
    expect(burnt).toBeGreaterThan(LEAVES / 20);
    let moved = 0;
    for (let n = 1; n <= STRIKES; n++) {
      stage.home();
      moved = Math.max(moved, await stage.strike(SWING));
      if (n % 4 > 0) continue;
      measure('struck', moved);
      expect(moved, 'leaves the strikes moved').toBeGreaterThan(0);
      moved = 0;
    }
    removeEventListener('unhandledrejection', rejected);
  });
});
