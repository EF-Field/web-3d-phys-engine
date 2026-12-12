import { beforeEach, describe, expect, it } from 'vitest';
import { SystemPriorities } from '../../../constants/systemPriorities';
import { System } from '../System';
import { systemBundle } from '../SystemBundle';
import { World } from '../World';

class Probe extends System {
  constructor(name: string, priority: number) {
    super(name, priority, 'logic');
  }

  update(): void {}
}

describe('World system bundles', () => {
  let world: World;

  beforeEach(() => {
    Reflect.set(World, 'instance', undefined);
    world = new World();
  });

  it('adds the systems of nested bundles, each at its own priority', () => {
    world.addSystems(
      systemBundle('outer', [
        new Probe('late', SystemPriorities.RENDER),
        systemBundle('inner', [new Probe('early', SystemPriorities.INPUT)]),
      ]),
    );
    expect(world.logicSystems.map((s) => s.name)).toEqual(['early', 'late']);
  });

  it('skips a bundle already added, as a whole', () => {
    world.addSystems(systemBundle('feature', [new Probe('a', SystemPriorities.INPUT)]));
    const second = new Probe('b', SystemPriorities.INPUT);
    world.addSystems(systemBundle('feature', [second]));
    expect(world.systems.has('b')).toBe(false);
    expect(world.logicSystems).toHaveLength(1);
  });

  it('removes a bundle whole, each of its systems destroyed, and may add it again', () => {
    const destroyed: string[] = [];
    class Owned extends Probe {
      destroy(): void {
        destroyed.push(this.name);
      }
    }
    const bundle = () =>
      systemBundle('debug', [
        new Owned('a', SystemPriorities.INPUT),
        systemBundle('nested', [new Owned('b', SystemPriorities.RENDER)]),
      ]);
    world.addSystems(bundle());
    expect(world.hasSystems('debug')).toBe(true);
    world.removeSystems('debug');
    expect(world.hasSystems('debug')).toBe(false);
    expect(world.hasSystems('nested')).toBe(false);
    expect(world.logicSystems).toHaveLength(0);
    expect(destroyed).toEqual(['a', 'b']);
    world.addSystems(bundle());
    expect(world.logicSystems.map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('stops running a removed system', () => {
    world.addSystems(systemBundle('feature', [new Probe('a', SystemPriorities.INPUT)]));
    world.removeSystem('a');
    expect(world.logicSystems).toHaveLength(0);
  });
});
