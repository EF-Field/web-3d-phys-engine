import { beforeEach, describe, expect, it } from 'vitest';
import { ColliderComponent } from '../../../components/physics/ColliderComponent';
import type { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import type { Vec3 } from '../../../types/types';
import { CollisionWorldSystem } from '../CollisionWorldSystem';

// An axis-aligned box as a triangle soup (12 triangles, outward winding irrelevant to queries)
function boxMesh(min: Vec3, max: Vec3) {
  const positions = new Float32Array(24);
  for (let i = 0; i < 8; i++) {
    positions.set(
      [i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]],
      i * 3,
    );
  }
  // prettier-ignore
  const indices = new Uint32Array([
    0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1,
    2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3,
  ]);
  return { kind: 'mesh' as const, positions, indices };
}

describe('CollisionWorldSystem', () => {
  let world: World;
  let collision: CollisionWorldSystem;
  let floor: Entity;
  let body: Entity;

  const add = (shape: ColliderComponent['shape3D']) => {
    const entity = world.createEntity('object');
    entity.addComponent(world.createComponent(ColliderComponent, { shape3D: shape! }));
    world.addEntity(entity);
    return entity;
  };

  beforeEach(async () => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    collision = new CollisionWorldSystem();
    world.addSystem(collision);
    await world.initSystems();
    // Floor top at y = 0; a step 0.3 high from x = 2; a wall at x = 10
    floor = add({ kind: 'box', center: [0, -0.5, 0], halfExtents: [50, 0.5, 50] });
    add(boxMesh([2, 0, -5], [6, 0.3, 5]));
    add(boxMesh([10, 0, -5], [11, 5, 5]));
    body = add({ kind: 'capsule', radius: 0.35, height: 1.7 });
    await world.updateRender(1 / 60);
  });

  // Walks the body from `feet` along x in small steps; returns the last move
  function walk(feet: Vec3, dx: number, steps: number) {
    let at = feet;
    let grounded = false;
    for (let i = 0; i < steps; i++) {
      const move = collision.moveCharacter(body, at, [dx, 0, 0], true)!;
      at = move.feet;
      grounded = move.grounded;
    }
    return { feet: at, grounded };
  }

  it('finds the ground under a point, with its normal', () => {
    const hit = collision.castGround([0, 5, 0], [0, -1, 0], 10)!;
    expect(hit.point[1]).toBeCloseTo(0, 4);
    expect(hit.normal[1]).toBeCloseTo(1, 4);
    expect(collision.castGround([3, 5, 0], [0, -1, 0], 10)!.point[1]).toBeCloseTo(0.3, 4);
  });

  it('stands on the floor and climbs a step', () => {
    const { feet, grounded } = walk([0, 0, 0], 0.05, 80);
    expect(grounded).toBe(true);
    expect(feet[0]).toBeGreaterThan(3.5);
    expect(feet[1]).toBeCloseTo(0.3, 3);
  });

  it('keeps to the ground down a step, and leaves it over an edge', () => {
    const down = walk([5, 0.3, 0], 0.05, 40);
    expect(down.grounded).toBe(true);
    expect(down.feet[1]).toBeCloseTo(0, 3);
  });

  it('keeps a standing body on ground a little below it, set down on it', () => {
    // Ended a move a hair above the floor (over a bump): still standing, put back on the floor
    const stands = collision.moveCharacter(body, [0, 0.08, 0], [0, 0, 0], true)!;
    expect(stands.grounded).toBe(true);
    expect(stands.feet[1]).toBeCloseTo(0, 2);
    // The same spot in the air is the air's
    const flies = collision.moveCharacter(body, [0, 0.08, 0], [0, 0, 0], false)!;
    expect(flies.grounded).toBe(false);
    expect(flies.feet[1]).toBeCloseTo(0.08, 3);
  });

  it('leaves the ground over a drop deeper than the snap', async () => {
    world.removeEntity(floor);
    await world.updateRender(1 / 60);
    const off = walk([5, 0.3, 0], 0.05, 40);
    expect(off.grounded).toBe(false);
    expect(off.feet[0]).toBeGreaterThan(6.4);
  });

  it('is stopped by a wall', () => {
    const { feet } = walk([8, 0, 0], 0.1, 60);
    // The wall's face at x = 10 minus the body's radius
    expect(feet[0]).toBeLessThan(10 - 0.3);
    expect(feet[0]).toBeGreaterThan(10 - 0.4);
  });

  it('drops a disabled collider out of the queries, and takes it back', async () => {
    floor.getComponent<ColliderComponent>(ColliderComponent.componentName).enabled = false;
    await world.updateRender(1 / 60);
    expect(collision.castGround([-20, 5, 0], [0, -1, 0], 10)).toBeUndefined();
    floor.getComponent<ColliderComponent>(ColliderComponent.componentName).enabled = true;
    await world.updateRender(1 / 60);
    expect(collision.castGround([-20, 5, 0], [0, -1, 0], 10)).toBeDefined();
  });

  it('leaves a body that is disabled to move freely', async () => {
    body.getComponent<ColliderComponent>(ColliderComponent.componentName).enabled = false;
    await world.updateRender(1 / 60);
    expect(collision.moveCharacter(body, [8, 0, 0], [5, 0, 0], true)).toBeUndefined();
  });

  it('removes the colliders of removed entities', async () => {
    // Three static shapes and the body's capsule
    expect(collision.colliderCount).toBe(4);
    world.removeEntity(floor);
    world.removeEntity(body);
    await world.updateRender(1 / 60);
    expect(collision.colliderCount).toBe(2);
    expect(collision.castGround([-20, 5, 0], [0, -1, 0], 10)).toBeUndefined();
  });

  it('takes a removed entity out of the queries before the next update', () => {
    world.removeEntity(floor);
    expect(collision.colliderCount).toBe(3);
    expect(collision.castGround([-20, 5, 0], [0, -1, 0], 10)).toBeUndefined();
  });

  it('gives a collider taken from the pool by another entity a body of its own', async () => {
    const old = body.getComponent<ColliderComponent>(ColliderComponent.componentName);
    world.removeEntity(body);
    const next = add({ kind: 'capsule', radius: 0.35, height: 1.7 });
    const reused = next.getComponent<ColliderComponent>(ColliderComponent.componentName);
    expect(reused).toBe(old);
    expect(reused.body).toBeUndefined();
    await world.updateRender(1 / 60);
    expect(collision.colliderCount).toBe(4);
    expect(reused.body?.entity).toBe(next);
    expect(collision.moveCharacter(next, [-20, 0, 0], [0.1, 0, 0], true)?.grounded).toBe(true);
  });

  it('lists its static colliders for a mirror, then what changes', async () => {
    const first = collision.staticChanges();
    expect(first.map((change) => change.kind)).toEqual(['add', 'add', 'add']);
    const floorId = first.find(
      (change) => change.kind === 'add' && change.shape.kind === 'box',
    )!.id;
    expect(collision.staticChanges()).toEqual([]);
    floor.getComponent<ColliderComponent>(ColliderComponent.componentName).enabled = false;
    await world.updateRender(1 / 60);
    world.removeEntity(floor);
    add({ kind: 'plane' });
    await world.updateRender(1 / 60);
    expect(collision.staticChanges()).toEqual([
      { kind: 'enable', id: floorId, enabled: false },
      { kind: 'remove', id: floorId },
      expect.objectContaining({ kind: 'add', shape: { kind: 'plane' } }),
    ]);
  });

  it('lists the character bodies where they were last moved to', () => {
    expect(collision.pushers()).toEqual([]);
    collision.moveCharacter(body, [-20, 0, 0], [0.1, 0, 0], true);
    const [pusher] = collision.pushers();
    expect(pusher.center[0]).toBeCloseTo(-19.9, 5);
    expect(pusher.halfHeight + pusher.radius).toBeCloseTo(0.85, 5);
  });

  describe('a body that blocks', () => {
    const REACH = 0.35 + 0.5;
    let other: Entity;
    const apart = (feet: Vec3, at: Vec3) => Math.hypot(feet[0] - at[0], feet[2] - at[2]);

    beforeEach(async () => {
      other = add({ kind: 'capsule', radius: 0.5, height: 2, blocks: true });
      await world.updateRender(1 / 60);
      collision.moveCharacter(other, [-3, 0, 0], [0, 0, 0], true);
    });

    it('stops one that walks straight into it', () => {
      const { feet, grounded } = walk([0, 0, 0], -0.1, 60);
      expect(feet[0]).toBeCloseTo(-3 + REACH, 2);
      expect(grounded).toBe(true);
    });

    it('is not stepped over however long the step', () => {
      const move = collision.moveCharacter(body, [0, 0, 0], [-8, 0, 0], true)!;
      expect(move.feet[0]).toBeCloseTo(-3 + REACH, 2);
    });

    it('is slid round by one that meets it off its middle', () => {
      let feet: Vec3 = [0, 0, 0.4];
      for (let i = 0; i < 120; i++) {
        feet = collision.moveCharacter(body, feet, [-0.1, 0, 0], true)!.feet;
        expect(apart(feet, [-3, 0, 0])).toBeGreaterThan(REACH - 0.02);
      }
      expect(feet[0]).toBeLessThan(-4);
    });

    it('is stopped by one that does not block', () => {
      collision.moveCharacter(body, [0, 0, 0], [0, 0, 0], true);
      let at: Vec3 = [-3, 0, 0];
      for (let i = 0; i < 60; i++) {
        at = collision.moveCharacter(other, at, [0.1, 0, 0], true)!.feet;
      }
      expect(at[0]).toBeCloseTo(-REACH, 2);
    });

    it('lets out one that has come to be in it', () => {
      let feet: Vec3 = [-2.8, 0, 0];
      for (let i = 0; i < 120; i++) {
        feet = collision.moveCharacter(body, feet, [0, 0, 0], true)!.feet;
      }
      expect(apart(feet, [-3, 0, 0])).toBeGreaterThan(REACH - 0.02);
    });

    it('is no way off for one above it', () => {
      const move = collision.moveCharacter(body, [0, 2.5, 0], [-6, 0, 0], false)!;
      expect(move.feet[0]).toBeCloseTo(-6, 2);
    });
  });

  it('lets bodies that do not block through one another', async () => {
    const other = add({ kind: 'capsule', radius: 0.5, height: 2 });
    await world.updateRender(1 / 60);
    collision.moveCharacter(other, [-3, 0, 0], [0, 0, 0], true);
    expect(walk([0, 0, 0], -0.1, 60).feet[0]).toBeCloseTo(-6, 1);
  });
});
