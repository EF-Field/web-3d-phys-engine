import { SystemPriorities } from '../../../constants/systemPriorities';
import { System } from '../System';
import { World } from '../World';
import { beforeEach, describe, expect, it, vi } from 'vitest';

class Flaky extends System {
  updates = 0;
  recovered = 0;
  // The updates (counted from 1) that throw
  failing = new Set<number>();

  constructor(name: string, priority: number) {
    super(name, priority, 'logic');
  }

  update(): void {
    if (this.failing.has(++this.updates)) throw new Error(`${this.name} failed`);
  }

  recover(): void {
    this.recovered++;
  }
}

describe('World system faults', () => {
  let world: World;

  beforeEach(() => {
    Reflect.set(World, 'instance', undefined);
    world = new World();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('runs the systems after one that throws, and has that one recover', async () => {
    const first = new Flaky('first', SystemPriorities.PHYSICS);
    const second = new Flaky('second', SystemPriorities.PHYSICS + 10);
    world.addSystem(first);
    world.addSystem(second);
    first.failing.add(1);

    await world.updateLogic(0.016);
    expect(second.updates).toBe(1);
    expect(first.recovered).toBe(1);

    await world.updateLogic(0.016);
    expect(first.updates).toBe(2);
    expect(world.suspendedSystems).toEqual([]);
  });

  it('suspends a system that throws twice in a row until it is resumed', async () => {
    const system = new Flaky('flaky', SystemPriorities.PHYSICS);
    world.addSystem(system);
    system.failing.add(1).add(2);
    const faults: unknown[][] = [];
    world.on('systemFault', (...args) => faults.push(args));

    for (let i = 0; i < 4; i++) await world.updateLogic(0.016);
    expect(system.updates).toBe(2);
    expect(world.suspendedSystems).toEqual(['flaky']);
    expect(faults).toHaveLength(2);

    world.resumeSystem('flaky');
    await world.updateLogic(0.016);
    expect(system.updates).toBe(3);
    expect(system.recovered).toBe(2);
    expect(world.suspendedSystems).toEqual([]);
  });

  it('does not suspend for faults with a good update between them', async () => {
    const system = new Flaky('flaky', SystemPriorities.PHYSICS);
    world.addSystem(system);
    system.failing.add(1).add(3);

    for (let i = 0; i < 4; i++) await world.updateLogic(0.016);
    expect(system.updates).toBe(4);
    expect(world.suspendedSystems).toEqual([]);
  });
});
