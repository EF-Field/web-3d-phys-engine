import { GLTF_DEFAULT_MATERIAL } from '@renderer/assets/GltfModel';
import { describe, expect, it } from 'vitest';
import { RigidPropsComponent } from '../../../components/physics/RigidPropsComponent';
import { World } from '../../../core/ecs/World';
import { createRigidProps } from '../../../entities/rigidProps';
import { CollisionWorldSystem } from '../CollisionWorldSystem';
import { PropActionSystem } from '../PropActionSystem';
import type { PropBackend } from '../props/backend';
import type { PropInput, PropOutput } from '../props/protocol';
import { PropWorldSystem } from '../props/PropWorldSystem';

// A simulation that answers only when told to
class HeldBackend implements PropBackend {
  readonly inputs: PropInput[] = [];
  private answer: ((output: PropOutput) => void) | undefined;

  async init(): Promise<void> {}

  run(input: PropInput): Promise<PropOutput> {
    this.inputs.push(input);
    return new Promise((resolve) => (this.answer = resolve));
  }

  release(): void {
    this.answer?.({ stepped: 0, stepMs: 0, stats: [] });
    this.answer = undefined;
  }

  dispose(): void {}
}

describe('PropWorldSystem', () => {
  it('gathers what happens while the simulation is busy into its next call, losing nothing', async () => {
    (World as unknown as { instance: World | null }).instance = null;
    const world = new World();
    const backend = new HeldBackend();
    const props = new PropWorldSystem(() => backend);
    world.addSystem(new CollisionWorldSystem());
    world.addSystem(new PropActionSystem());
    world.addSystem(props);
    await world.initSystems();
    const entity = createRigidProps(world, {
      label: 'cubes',
      unit: 1,
      kinds: [
        {
          id: 'cube',
          halfExtents: [0.1, 0.1, 0.1],
          mass: 1,
          air: 'body',
          material: GLTF_DEFAULT_MATERIAL,
        },
      ],
      props: [0, 1, 2].map(() => ({
        kind: 0,
        position: [0, 0, 0] as [number, number, number],
        rotation: [0, 0, 0, 1] as [number, number, number, number],
        dormant: true,
      })),
    });
    const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(1);
    expect(backend.inputs[0].fields.map((change) => change.kind)).toEqual(['add']);
    // Three frames while the first call is out
    for (const index of [0, 1, 2]) {
      props.placeProp(field, index, [index, 1, 0], [0, 0, 0, 1]);
      await world.updateRender(1 / 60);
    }
    expect(backend.inputs).toHaveLength(1);
    backend.release();
    await world.updateRender(1 / 60);
    expect(backend.inputs).toHaveLength(2);
    const next = backend.inputs[1];
    expect(next.commands.map((command) => command.kind === 'place' && command.index)).toEqual([
      0, 1, 2,
    ]);
    expect(next.dt).toBeCloseTo(4 / 60, 9);
  });
});
