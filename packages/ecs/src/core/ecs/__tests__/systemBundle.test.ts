import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SystemPriorities } from '../../../constants/systemPriorities';
import { Component } from '../Component';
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
    expect(destroyed).toEqual(['b', 'a']);
    world.addSystems(bundle());
    expect(world.logicSystems.map((s) => s.name)).toEqual(['a', 'b']);
  });

  it('stops running a removed system', () => {
    world.addSystems(systemBundle('feature', [new Probe('a', SystemPriorities.INPUT)]));
    world.removeSystem('a');
    expect(world.logicSystems).toHaveLength(0);
  });

  it('lays what a bundle needs as it is added and takes it away after its systems stop', () => {
    const events: string[] = [];
    class Owned extends Probe {
      destroy(): void {
        events.push(`destroy ${this.name}`);
      }
    }
    const bundle = systemBundle('feature', [new Owned('a', SystemPriorities.INPUT)], {
      attach: () => events.push('attach'),
      detach: (w) => events.push(`detach, running ${w.hasSystems('feature')}`),
    });
    world.addSystems(bundle);
    expect(events).toEqual(['attach']);
    world.removeSystems('feature');
    expect(events).toEqual(['attach', 'detach, running false', 'destroy a']);
    expect(world.logicSystems).toHaveLength(0);
  });

  it('initializes a bundle added after the world started before any of it runs', async () => {
    await world.initSystems();
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    class Slow extends Probe {
      async init(): Promise<void> {
        events.push(`init ${this.name}${this.world === world ? '' : ' without its world'}`);
        if (this.name === 'early') await gate;
      }
    }
    const added = world.addSystems(
      systemBundle('late', [
        new Slow('later', SystemPriorities.RENDER),
        new Slow('early', SystemPriorities.INPUT),
      ]),
    );
    expect(world.hasSystems('late')).toBe(true);
    expect(world.logicSystems).toHaveLength(0);
    release();
    await added;
    expect(events).toEqual(['init early', 'init later']);
    expect(world.logicSystems.map((s) => s.name)).toEqual(['early', 'later']);
  });

  it('never runs a bundle removed while its systems were initializing', async () => {
    await world.initSystems();
    const destroyed: string[] = [];
    class Owned extends Probe {
      async init(): Promise<void> {}
      destroy(): void {
        destroyed.push(this.name);
      }
    }
    const added = world.addSystems(systemBundle('late', [new Owned('a', SystemPriorities.INPUT)]));
    world.removeSystems('late');
    await added;
    expect(world.logicSystems).toHaveLength(0);
    expect(destroyed).toEqual(['a']);
  });

  it('pools the component classes a bundle names: one removed with its entity is the next made', () => {
    class Foreign extends Component {
      static componentName = 'Foreign';
      value: number;

      constructor(props: { value: number }) {
        super(Foreign.componentName);
        this.value = props.value;
      }
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    world.addSystems(systemBundle('feature', [], { components: [Foreign] }));
    const first = world.createComponent<Foreign, typeof Foreign>(Foreign, { value: 1 });
    const entity = world.createEntity('object');
    entity.addComponent(first);
    world.addEntity(entity);
    world.removeEntity(entity);
    world.updateLogic(0);
    const second = world.createComponent<Foreign, typeof Foreign>(Foreign, { value: 2 });
    expect(second).toBe(first);
    expect(second.value).toBe(2);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
