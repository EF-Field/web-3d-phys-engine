import type RAPIER from '@dimforge/rapier3d-simd/rapier.js';
import { Physics } from '@physics';
import type { Vec3 } from '../../../../types/types';

/**
 * The force fields on a body of the world: a force, like gravity's, worked out within the step (a
 * velocity given ahead of it would count as motion and keep a body pressed against others from
 * ever sleeping), and their damping of its motion.
 *
 * A body's two accelerations, world units a second², are kept for it at `at` in two arrays:
 * `held`, the fields' where it last lay, and `forced`, the one they last moved it by, worked out
 * where the step gives it (PropWorld.lead).
 */
export class BodyHold {
  private readonly gained = new Float32Array(3);
  private readonly point: Vec3 = [0, 0, 0];

  /**
   * Accelerates a body until the next step and damps its motion over `dt`. One asleep rests in
   * balance with the field it fell asleep in, and stays asleep until the field where it lies is
   * another: only then is it woken.
   */
  hold(
    body: RAPIER.RigidBody,
    field: Physics.Field.Sum,
    lead: number,
    dt: number,
    held: Float32Array,
    forced: Float32Array,
    at: number,
  ): void {
    const { gained: a } = this;
    let rate = this.sample(body, field, 0);
    if (body.isSleeping()) {
      if (a[0] === held[at] && a[1] === held[at + 1] && a[2] === held[at + 2]) return;
      body.wakeUp();
    }
    held.set(a, at);
    const v = body.linvel();
    if (lead > 0 && (v.x !== 0 || v.y !== 0 || v.z !== 0)) rate = this.sample(body, field, lead);
    forced.set(a, at);
    if (rate === 0 && a[0] === 0 && a[1] === 0 && a[2] === 0) return;
    const mass = body.mass();
    body.addForce({ x: a[0] * mass, y: a[1] * mass, z: a[2] * mass }, false);
    if (rate === 0) return;
    const kept = Math.exp(-rate * dt);
    body.setLinvel({ x: v.x * kept, y: v.y * kept, z: v.z * kept }, false);
  }

  /**
   * The force worked out again where the body has come to between two steps of one call
   * (PropWorld.step): changed by what the field differs by there from where it was last asked.
   */
  again(
    body: RAPIER.RigidBody,
    field: Physics.Field.Sum,
    lead: number,
    forced: Float32Array,
    at: number,
  ): void {
    const { gained: a } = this;
    this.sample(body, field, lead);
    const mass = body.mass();
    body.addForce(
      {
        x: (a[0] - forced[at]) * mass,
        y: (a[1] - forced[at + 1]) * mass,
        z: (a[2] - forced[at + 2]) * mass,
      },
      false,
    );
    forced.set(a, at);
  }

  // The field where the body is `lead` seconds on, into `gained`: the rate of its damping
  private sample(body: RAPIER.RigidBody, field: Physics.Field.Sum, lead: number): number {
    const { point } = this;
    const t = body.translation();
    point[0] = t.x;
    point[1] = t.y;
    point[2] = t.z;
    if (lead > 0) {
      const v = body.linvel();
      point[0] += v.x * lead;
      point[1] += v.y * lead;
      point[2] += v.z * lead;
    }
    return Physics.Field.sample(this.gained, 0, field, point);
  }
}
