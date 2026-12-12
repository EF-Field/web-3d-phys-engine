import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { aeroForce, quatOf, throwVelocity, type Turbulence } from '../propAir';
import { type PropActions, type PropPull, type PropSweep, WAKE_TURBULENCE } from './actions';
import { holdAcceleration } from './hold';
import { kickVelocity } from './kick';
import type { FieldKind, HoldInput } from './protocol';
import type { PropWorld } from './PropWorld';

// Air slower than this (world units a second) leaves a resting prop asleep
const STILL_AIR = 1e-3;
const DOWN: Vec3 = [0, -1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/**
 * The loose props' bodies against what acts on them (PropActions): every body takes the force of
 * the air at it (propAir: still air is drag too, which is what makes a leaf flutter down), left
 * on its body for the world's next steps; a pull throws the bodies within its reach toward its
 * center, a sweeping blade carries each body it passes through along, and a hold accelerates and
 * damps the bodies in its column. A field that heaps its
 * plates is pulled by PropPiles, which also holds the props of its heaps and clusters.
 */
export class PropBodies {
  private readonly reached: RAPIER.RigidBody[] = [];
  private readonly random = new ParticleRandom(0x4b1c);
  private readonly kicked = new Float32Array(3);
  private readonly held = new Float32Array(3);

  private readonly orientation = quat.create();
  private readonly point = vec3.create();
  private readonly target = vec3.create();
  private readonly air = vec3.create();
  private readonly swirl = vec3.create();
  private readonly velocity = vec3.create();
  private readonly force = vec3.create();
  private readonly offset = vec3.create();
  private readonly scratch = {
    flow: vec3.create(),
    normal: vec3.create(),
    along: vec3.create(),
    axis: vec3.create(),
  };

  constructor(private readonly world: PropWorld) {}

  update(actions: PropActions, deltaTime: number): void {
    for (const pull of actions.pulls) this.pull(pull);
    for (const sweep of actions.sweeps) this.cut(sweep, deltaTime);
    if (deltaTime <= 0) return;
    for (const hold of actions.holds) this.hold(hold, deltaTime);
    for (const field of this.world.fields.values()) {
      const eddies = actions.eddies(field.unit);
      for (let i = 0; i < field.bodies.length; i++) {
        const body = field.bodies[i];
        if (!body.isEnabled()) continue;
        const prop = field.props[i];
        this.blow(actions, body, field.kinds[prop.kind], field.unit, prop.scale, eddies, deltaTime);
      }
    }
  }

  /**
   * Every prop body within a kick's column, of every field, gains its velocity, scattered its
   * own way. A cluster's ball is not a prop's body: PropPiles breaks it up.
   */
  kick(actions: PropActions): void {
    const added = this.kicked;
    for (const kick of actions.kicks) {
      const { base, radius, height } = kick;
      const column = new this.world.rapier.Cylinder(height / 2, radius);
      const center: Vec3 = [base[0], base[1] + height / 2, base[2]];
      for (const body of this.world.propsIn(center, IDENTITY, column, this.reached)) {
        if (!this.world.propOf(body) || !body.isEnabled()) continue;
        const v = body.linvel();
        kickVelocity(added, 0, kick, this.random);
        body.setLinvel({ x: v.x + added[0], y: v.y + added[1], z: v.z + added[2] }, true);
      }
    }
  }

  // A hold accelerates every prop body in its column over `deltaTime` and damps its motion
  private hold(hold: HoldInput, deltaTime: number): void {
    const { base, radius, height, rate } = hold;
    const column = new this.world.rapier.Cylinder(height / 2, radius);
    const center: Vec3 = [base[0], base[1] + height / 2, base[2]];
    const kept = Math.exp(-rate * deltaTime);
    const a = this.held;
    for (const body of this.world.propsIn(center, IDENTITY, column, this.reached)) {
      if (!this.world.propOf(body) || !body.isEnabled()) continue;
      const t = body.translation();
      holdAcceleration(a, 0, hold, [t.x, t.y, t.z]);
      const v = body.linvel();
      body.setLinvel(
        {
          x: (v.x + a[0] * deltaTime) * kept,
          y: (v.y + a[1] * deltaTime) * kept,
          z: (v.z + a[2] * deltaTime) * kept,
        },
        true,
      );
    }
  }

  // A pull throws the bodies within its reach `share` of the way toward its center, landing after
  // its flight
  private pull(pull: PropPull): void {
    const { center, radius, share, flight } = pull;
    const ball = new this.world.rapier.Ball(radius);
    for (const body of this.world.propsIn(center, IDENTITY, ball, this.reached)) {
      const owner = this.world.propOf(body);
      if (!owner || owner.field.pile) continue;
      const t = body.translation();
      vec3.set(this.point, t.x, t.y, t.z);
      vec3.lerp(this.target, this.point, center, share);
      this.target[1] = this.point[1];
      throwVelocity(
        this.velocity,
        this.point,
        this.target,
        flight,
        Physics.const.GRAVITY * body.gravityScale(),
      );
      body.setLinvel({ x: this.velocity[0], y: this.velocity[1], z: this.velocity[2] }, true);
    }
  }

  // A blade's sweep hits each body it passed through once a strike, carrying it on at the blade's
  // velocity there
  private cut(sweep: PropSweep, deltaTime: number): void {
    if (deltaTime <= 0) return;
    const { hits, transfer, lift, radius } = sweep;
    for (const body of this.world.propsIn(sweep.at, sweep.rotation, sweep.shape, this.reached)) {
      // Only a prop's own body: a blade cuts through a cluster rather than batting its ball away
      if (hits.has(body.handle) || !this.world.propOf(body)) continue;
      hits.add(body.handle);
      const t = body.translation();
      vec3.set(this.point, t.x, t.y, t.z);
      sweep.bladeAt(this.point, this.target, this.velocity);
      vec3.subtract(this.offset, this.target, this.point);
      // The blade's velocity carried over, lifted, less what the prop already had; struck on its
      // side facing the blade
      const unit = body.gravityScale();
      const moving = body.linvel();
      const mass = body.mass();
      vec3.set(
        this.force,
        (this.velocity[0] * transfer - moving.x) * mass,
        (this.velocity[1] * transfer + lift * unit - moving.y) * mass,
        (this.velocity[2] * transfer - moving.z) * mass,
      );
      const reach = vec3.length(this.offset);
      const surface = Math.min(reach, radius) / Math.max(reach, 1e-6);
      body.applyImpulseAtPoint(
        { x: this.force[0], y: this.force[1], z: this.force[2] },
        {
          x: this.point[0] + this.offset[0] * surface,
          y: this.point[1] + this.offset[1] * surface,
          z: this.point[2] + this.offset[2] * surface,
        },
        true,
      );
    }
  }

  // Leaves on a prop's body the force of the air at it until the next frame
  private blow(
    actions: PropActions,
    body: RAPIER.RigidBody,
    kind: FieldKind,
    unit: number,
    scale: number,
    eddies: Turbulence,
    deltaTime: number,
  ): void {
    // A force applied off the center leaves a torque too, which resetForces keeps
    body.resetForces(false);
    body.resetTorques(false);
    const t = body.translation();
    vec3.set(this.point, t.x, t.y, t.z);
    actions.air(this.air, this.point, WAKE_TURBULENCE, eddies, this.swirl);
    if (body.isSleeping() && vec3.length(this.air) < STILL_AIR) return;
    const v = body.linvel();
    vec3.set(this.velocity, v.x, v.y, v.z);
    // A plate in moving air looks for a surface it lies on, a chord under it
    let ground: vec3 | undefined;
    if (kind.air === 'plate' && vec3.length(this.air) >= STILL_AIR) {
      const chord = 2 * Math.max(kind.halfExtents[0], kind.halfExtents[2]) * unit;
      ground = this.world.castGround(this.point, DOWN, chord)?.normal;
    }
    aeroForce(
      kind,
      quatOf(this.orientation, body.rotation()),
      this.velocity,
      this.air,
      unit,
      scale,
      deltaTime,
      this.force,
      this.offset,
      this.scratch,
      ground,
      actions.density(this.point),
    );
    const f = this.force;
    const o = this.offset;
    body.addForceAtPoint(
      { x: f[0], y: f[1], z: f[2] },
      { x: t.x + o[0], y: t.y + o[1], z: t.z + o[2] },
      // Still air is only drag on what already moves: it lets a prop come to rest and sleep
      vec3.length(this.air) >= STILL_AIR,
    );
  }
}
