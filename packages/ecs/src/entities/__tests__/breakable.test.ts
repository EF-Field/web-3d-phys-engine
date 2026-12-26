import { shardPattern } from '@renderer/geometry/shards/pattern';
import type { ShardCut, ShardMesh, ShardTexture } from '@renderer/geometry/shards/types';
import type { AnyMesh3DShapeDescriptor, Vertex3D } from '@renderer/geometry/types';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BreakableComponent } from '../../components/physics/BreakableComponent';
import { Mesh3DComponent } from '../../components/physics/mesh/Mesh3DComponent';
import { World } from '../../core/ecs/World';
import { ShatterSystem } from '../../systems/physics/ShatterSystem';
import { type BreakableBody, makeBreakable } from '../breakable';

const BREAKS = {
  size: 0.2,
  most: 200,
  threshold: 100,
  scatter: 0.15,
  energy: 12,
  density: 50,
  lifetime: 6,
};

describe('makeBreakable on a mesh that is no glTF model', () => {
  const world = new World();
  world.addSystem(new ShatterSystem());
  // The asset workers' job, here
  const run = vi.fn(
    async (_kind: string, job: { meshes: ShardMesh[]; textures: ShardTexture[]; cut: ShardCut }) =>
      shardPattern(job.meshes, job.textures, job.cut),
  );
  beforeAll(() => AssetLoader.useWorkers({ run } as never));
  afterAll(() => AssetLoader.useWorkers(undefined));
  afterEach(() => run.mockClear());

  async function broken(
    descriptor: AnyMesh3DShapeDescriptor,
    body: BreakableBody = { mass: { density: 500 } },
  ) {
    const entity = world.createEntity('object');
    entity.addComponent(world.createComponent(Mesh3DComponent, { descriptor }));
    await makeBreakable(world, entity, body, BREAKS);
    return entity.getComponent<BreakableComponent>(BreakableComponent.componentName);
  }

  it('fills a cube with shards of the colour it is given', async () => {
    const { pattern, mass } = await broken(
      { type: 'cube' },
      { mass: { density: 500 }, scale: 2, color: [1, 0, 0] },
    );
    const { shards } = pattern;
    expect(shards.count).toBeGreaterThan(150);
    expect(shards.count).toBeLessThanOrEqual(200);
    for (const center of shards.centers) expect(Math.abs(center)).toBeLessThan(0.5);
    // To its corners: the farthest shards' middles lie within a shard of them
    expect(Math.max(...shards.centers)).toBeGreaterThan(0.35);
    expect(new Set(shards.colors)).toEqual(new Set([0xff0000]));
    // 500 kg/m³ of 8 m³, as finely as the cells have it
    expect(mass / 4000).toBeGreaterThan(0.85);
    expect(mass / 4000).toBeLessThan(1.15);
  });

  it('leaves the hole of a torus open', async () => {
    const { pattern } = await broken({
      type: 'torus',
      params: { radius: 0.5, minorRadius: 0.15 },
    });
    const { centers, count } = pattern.shards;
    for (let i = 0; i < count; i++) {
      const [x, y, z] = centers.subarray(3 * i, 3 * i + 3);
      expect(Math.hypot(x, y, z)).toBeGreaterThan(0.3);
    }
  });

  it('cuts a mesh of its own, once for all that share its vertices', async () => {
    const corner = (x: number, y: number, z: number): Vertex3D => ({ position: [x, y, z] });
    const vertices = [corner(0, 0, 0), corner(1, 0, 0), corner(0, 1, 0), corner(0, 0, 1)];
    const indices = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
    const first = await broken({ type: 'mesh', vertices, indices });
    const second = await broken({ type: 'mesh', vertices, indices });
    // A sixth of a cubic metre in cubes of 20 cm
    expect(first.pattern.shards.count).toBeGreaterThan(15);
    expect(first.pattern.shards.count).toBeLessThan(25);
    expect(second.pattern).toBe(first.pattern);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('takes no lines', async () => {
    const vertices: Vertex3D[] = [{ position: [0, 0, 0] }, { position: [1, 0, 0] }];
    await expect(
      broken({ type: 'mesh', vertices, indices: [0, 1], primitiveType: 'line-list' }),
    ).rejects.toThrow('line-list');
  });
});
