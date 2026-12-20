import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd/rapier.js';
import { quat } from 'gl-matrix';
import { Scope } from '../../../../core/spatial/Scope';
import type { SpatialGrid } from '../../../../core/spatial/SpatialGrid';
import type { Vec3 } from '../../../../types/types';
import { quatOf } from '../../propAir';
import { BROADSIDE } from '../models/models';
import { PropState } from '../protocol';
import type { PropWorld } from '../simulation/PropWorld';
import { freedAt } from './shared/blows';
import { RESTING } from './Flight';
import { layFlat } from './shared/lie';
import type { BodyRole, PropHolder, PropModule, PropRoles, PropStep } from './PropModule';
import type { PropRows } from './PropRows';

const DOWN: Vec3 = [0, -1, 0];
// Props put back into the world a step, at most: a strike on a large heap spreads its cost over
// steps
const RELEASE_BUDGET = 200;
// Metres a second: a prop slower than this, touching something, has come to rest — on the ground,
// on a box or on another — and goes to rest then rather than waiting to sleep (a crowd of plates
// lying on each other keeps waking each other, and would never sleep)
const SETTLED = 0.05;
// Metres: a prop this near a thing it can run into (PropWorld.solids) is a body of its own, and
// one twice as far from every one flies without. Between the two it stays what it is.
const CONTACT_RANGE = 0.5;

/**
 * The field's props with bodies of their own in the world, which PropBodies moves: when one needs
 * its body no more, at rest or clear of what it can run into, and when one is to have a body
 * again. Those waiting for one are this module's.
 */
export class Embodied implements PropModule, PropHolder, BodyRole {
  // Out of the world because of what they lay in, which to the main thread they have not left yet
  readonly state = PropState.PILED;
  private readonly id: number;
  // Those waiting, oldest first from `head` on, and how many of them still do
  private readonly waiting: number[] = [];
  private head = 0;
  private count = 0;
  private readonly where = new Scope();
  private readonly orientation = quat.create();
  private readonly gained = new Float32Array(3);

  constructor(
    private readonly rows: PropRows,
    private readonly roles: PropRoles,
  ) {
    this.id = rows.enrol(this);
  }

  /** How many props wait for a body. */
  get size(): number {
    return this.count;
  }

  queue(index: number): void {
    this.rows.give(index, this.id);
    this.waiting.push(index);
    this.count++;
  }

  // Its entry stays and is skipped
  release(): void {
    this.count--;
  }

  /**
   * What has come to rest goes to rest with the others, but where the force fields would free it
   * again at once (PropModel.frees).
   */
  rest(step: PropStep): void {
    const { world, field, facts, posed } = step;
    const held = facts.field.sources.length > 0;
    const freed = freedAt(step, this.rows.gravity);
    for (const index of field.live) {
      const body = field.bodies[index]!;
      if (!this.rests(step, body, index)) continue;
      const t = body.translation();
      const at: Vec3 = [t.x, t.y, t.z];
      if (held && freed(at)) continue;
      const r = body.rotation();
      const rotation = [r.x, r.y, r.z, r.w];
      this.rows.enter(index, at, rotation);
      this.roles.rest.lay(index, at, rotation);
      world.leave(field, index);
      posed(index);
    }
  }

  // Whether a prop comes to rest now: asleep where it lies, or falling onto the top of what rests
  // there, where it is laid down flat but for a lean
  private rests({ world, field, random }: PropStep, body: RAPIER.RigidBody, index: number) {
    const t = body.translation();
    const half = this.rows.layerOf(index) / 2;
    const top = this.roles.rest.topAt(t.x, t.z);
    const v = body.linvel();
    const still =
      body.isSleeping() ||
      (Math.hypot(v.x, v.y, v.z) < SETTLED * field.unit && world.touching(body));
    if (still) {
      // A heap stands on the ground and nothing else: what lies on a box or a character would be
      // left in the air when that moves away. So only within its own half length of the ground or
      // of what rests there, as far as one leaning on it stands
      const { halfExtents } = field.kinds[field.props[index].kind];
      const reach = Math.max(halfExtents[0], halfExtents[2]) * field.unit;
      if (top !== undefined && t.y - top <= reach) return true;
      return world.castGround([t.x, t.y, t.z], DOWN, reach) !== undefined;
    }
    if (top === undefined || t.y - half > top || v.y > 0) return false;
    const q = quatOf(this.orientation, body.rotation());
    layFlat(q, () => random.next());
    body.setRotation({ x: q[0], y: q[1], z: q[2], w: q[3] }, false);
    body.setTranslation({ x: t.x, y: top + half, z: t.z }, false);
    return true;
  }

  /** A slow body the force fields hold in balance in the air goes into a cluster (GatherRole). */
  hold(step: PropStep): void {
    const { world, field, facts } = step;
    const { clusters } = this.roles;
    if (!clusters || facts.field.sources.length === 0) return;
    const { rows, gained } = this;
    for (const index of field.live) {
      const body = field.bodies[index]!;
      const v = body.linvel();
      if (Math.hypot(v.x, v.y, v.z) >= RESTING * field.unit) continue;
      const t = body.translation();
      const at: Vec3 = [t.x, t.y, t.z];
      Physics.Field.sample(gained, 0, facts.field, at);
      const r = body.rotation();
      const rotation = [r.x, r.y, r.z, r.w];
      rows.enter(index, at, rotation);
      // A body is slow where it lies on something, which is no rest in the air: only balance is
      if (clusters.settle(step, index, at, rotation, gained, false)) world.leave(field, index);
    }
  }

  // A prop in the air is a body of its own only where that tells: near what it can run into
  // (PropWorld.solids), unless a blade's blow still carries it (PropWorld.carried: what it runs
  // into then turns it little). One with a body keeps it while it tumbles faster than BROADSIDE.
  // Anywhere else it meets the ground, what rests, a cluster, a character and the others, all of
  // which the modules answer for a prop that flies without a body, at a fraction of what a body
  // costs. So how many bodies there are goes by how many props are about the things in their way
  // and how many were just struck, not by how many are in the air.
  exchange(step: PropStep): void {
    this.hand(step);
    const { world, field } = step;
    const { rows, where, roles } = this;
    const { unit } = field;
    const size = CONTACT_RANGE * unit;
    const near = solidsWithin(world, size, 1);
    const about = solidsWithin(world, size, 2);
    for (const index of [...field.live]) {
      const body = field.bodies[index]!;
      const t = body.translation();
      if (about.occupied(t.x, t.y, t.z)) continue;
      const v = body.linvel();
      if (Math.hypot(v.x, v.y, v.z) > BROADSIDE * unit) continue;
      const at: Vec3 = [t.x, t.y, t.z];
      const ground = world.castGround(at, DOWN, 1e4 * unit);
      if (!ground) continue;
      const r = body.rotation();
      rows.enter(index, at, [r.x, r.y, r.z, r.w], [v.x, v.y, v.z]);
      roles.free.take(index, ground.point[1]);
      world.leave(field, index);
    }
    if (near.cells === 0) return;
    where.clear();
    world.solids((center, radius) => {
      // `near` is held by whole cells, so up to one further out
      where.sphere(center.x, center.y, center.z, radius + 2 * size);
    });
    const { pose } = rows;
    roles.free.within(where, (index, velocity) => {
      const s = index * 7;
      if (field.struck[index] !== 0) return;
      if (!near.occupied(pose[s], pose[s + 1], pose[s + 2])) return;
      rows.give(index, 0);
      this.enter(step, index, velocity);
    });
  }

  // Those waiting come into the world, up to a step's budget
  private hand(step: PropStep): void {
    const { rows, waiting } = this;
    for (let budget = RELEASE_BUDGET; budget > 0 && this.head < waiting.length;) {
      const index = waiting[this.head++];
      if (!rows.in(index, this.id)) continue;
      rows.give(index, 0);
      this.enter(step, index, rows.velocity.subarray(index * 3, index * 3 + 3));
      budget--;
    }
    if (this.head < waiting.length) return;
    waiting.length = 0;
    this.head = 0;
  }

  // A prop comes into the world as a body, at its pose and `velocity`, spinning as it is fast
  private enter({ world, field, random }: PropStep, index: number, velocity: ArrayLike<number>) {
    const { pose } = this.rows;
    const s = index * 7;
    const body = world.enter(field, index, pose.subarray(s, s + 3), pose.subarray(s + 3, s + 7));
    const [x, y, z] = [velocity[0], velocity[1], velocity[2]];
    body.setLinvel({ x, y, z }, true);
    const spin = (4 * Math.hypot(x, y, z)) / field.unit;
    const turn = () => spin * (random.next() - 0.5);
    body.setAngvel({ x: turn(), y: turn(), z: turn() }, true);
  }
}

// The cells, `size` wide, within `reach` of them of what a prop can run into: one grid a step
// for the fields of one unit. Each reach has a grid of its own, for every prop with a body asks
// whether it is within
function solidsWithin(world: PropWorld, size: number, reach: number): SpatialGrid {
  const { index } = world;
  const name = `solids:${size}:${reach}`;
  if (!index.has(name)) {
    index.define(name, {
      cellSize: size,
      fill: (grid) =>
        world.solids((center, radius) =>
          grid.insertSphere(0, center.x, center.y, center.z, radius + reach * size),
        ),
    });
  }
  return index.grid(name);
}
