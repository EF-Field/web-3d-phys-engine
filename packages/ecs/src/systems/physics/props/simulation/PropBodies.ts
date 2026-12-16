import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../../types/types';
import { ParticleRandom } from '../../../rendering/particles/random';
import { aeroForce, type Eddies, quatOf } from '../../propAir';
import { BodyHold } from './BodyHold';
import { type PropFacts, type PropSweep, WAKE_TURBULENCE } from '../facts/facts';
import { kickVelocity } from '../facts/kick';
import type { PropModels } from '../models/models';
import type { FieldKind } from '../protocol';
import type { PropField, PropWorld } from './PropWorld';

// m/s: a body slower than this rests where it is, for the ground to throw it
const RESTING = 0.5;
// Air slower than this (world units a second) leaves a resting prop asleep
const STILL_AIR = 1e-3;
const DOWN: Vec3 = [0, -1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };

/**
 * The loose props' bodies against what happens to them (PropFacts), as the level of physics
 * where each lies answers it (PropModels): every body takes the force of the air at it (propAir:
 * still air is drag too, which is what makes a leaf flutter down), left on its body for the
 * world's next steps; a sweeping blade strikes each body it passes through, and a hold
 * accelerates and damps the bodies in its region. What a field's props do together, out of
 * bodies of their own, is its modules' (PropStages).
 */
export class PropBodies {
  private readonly reached: RAPIER.RigidBody[] = [];
  private readonly random = new ParticleRandom(0x4b1c);
  private readonly kicked = new Float32Array(3);
  private readonly bodyHold = new BodyHold();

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

  update(facts: PropFacts, models: PropModels, deltaTime: number): void {
    for (const sweep of facts.sweeps) this.cut(sweep, models, deltaTime);
    if (deltaTime <= 0) return;
    for (const field of this.world.fields.values()) {
      const eddies = facts.eddies(field.unit);
      for (const i of field.live) {
        const body = field.bodies[i]!;
        const prop = field.props[i];
        this.blow(models, body, field.made[i], field.unit, prop.scale, eddies, deltaTime);
      }
    }
    // After the air: it clears the forces left on each body before it leaves its own
    this.hold(facts, deltaTime);
  }

  /**
   * Every prop body within a kick's column, of every field, gains its velocity, scattered its
   * own way. A cluster's ball is not a prop's body: Clusters breaks it up.
   */
  kick(facts: PropFacts): void {
    const added = this.kicked;
    const at: Vec3 = [0, 0, 0];
    for (const kick of facts.kicks) {
      for (const body of this.bodiesIn(kick.region)) {
        if (!this.world.propOf(body)) continue;
        const t = body.translation();
        at[0] = t.x;
        at[1] = t.y;
        at[2] = t.z;
        if (!Physics.Volume.contains(kick.region, at)) continue;
        const v = body.linvel();
        // The ground throws what rests on it, not what goes by over it
        const resting =
          body.isSleeping() || Math.hypot(v.x, v.y, v.z) < RESTING * body.gravityScale();
        if (kick.jolt && !resting) continue;
        kickVelocity(added, 0, kick, this.random, at);
        body.setLinvel({ x: v.x + added[0], y: v.y + added[1], z: v.z + added[2] }, true);
      }
    }
  }

  // The bodies whose colliders meet the box about a region
  private bodiesIn(region: Physics.Volume.Shape): RAPIER.RigidBody[] {
    const [low, high] = Physics.Volume.bounds(region);
    const box = new this.world.rapier.Cuboid(
      (high[0] - low[0]) / 2,
      (high[1] - low[1]) / 2,
      (high[2] - low[2]) / 2,
    );
    const center: Vec3 = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2];
    return this.world.propsIn(center, IDENTITY, box, this.reached);
  }

  // The force fields on every prop body (BodyHold), but those a blow still carries
  private hold(facts: PropFacts, deltaTime: number): void {
    const { field: sum } = facts;
    const lead = this.world.lead(deltaTime);
    const none = sum.sources.length === 0;
    for (const field of this.world.fields.values()) {
      const { held, forced } = field;
      for (const i of field.live) {
        const at = i * 3;
        // No field now and none before: nothing to ask the body
        if (none && held[at] === 0 && held[at + 1] === 0 && held[at + 2] === 0) continue;
        const body = field.bodies[i]!;
        if (this.carried(field, i, body)) continue;
        this.bodyHold.hold(body, sum, lead, deltaTime, held, forced, at);
      }
    }
  }

  /**
   * The force fields' forces on the bodies, worked out again where the bodies have come to
   * between two steps of one call (PropWorld.step). `lead`: PropWorld.lead.
   */
  holdOn(facts: PropFacts, lead: number): void {
    if (facts.field.sources.length === 0) return;
    for (const field of this.world.fields.values()) {
      for (const i of field.live) {
        const body = field.bodies[i]!;
        if (body.isSleeping() || this.carried(field, i, body)) continue;
        this.bodyHold.again(body, facts.field, lead, field.forced, i * 3);
      }
    }
  }

  private carried(field: PropField, index: number, body: RAPIER.RigidBody): boolean {
    if (!field.struck[index]) return false;
    const v = body.linvel();
    return this.world.carried(field, index, Math.hypot(v.x, v.y, v.z));
  }

  // A blade's sweep strikes each body it passed through once a strike, as the level where the
  // body lies answers it, on its side facing the blade
  private cut(sweep: PropSweep, models: PropModels, deltaTime: number): void {
    if (deltaTime <= 0) return;
    const { hits, radius } = sweep;
    for (const body of this.world.propsIn(sweep.at, sweep.rotation, sweep.shape, this.reached)) {
      // Only a prop's own body: a blade cuts through a cluster rather than batting its ball away
      const owner = this.world.propOf(body);
      if (hits.has(body.handle) || !owner) continue;
      hits.add(body.handle);
      const { field, index } = owner;
      if (field.kinds[field.props[index].kind].air === 'plate') field.strike(index);
      const t = body.translation();
      vec3.set(this.point, t.x, t.y, t.z);
      sweep.bladeAt(this.point, this.target, this.velocity);
      vec3.subtract(this.offset, this.target, this.point);
      const unit = body.gravityScale();
      const moving = body.linvel();
      const mass = body.mass();
      const struck = vec3.set(this.velocity, moving.x, moving.y, moving.z);
      models.at(this.point).strike(struck, 0, sweep, this.point, mass, unit);
      vec3.set(
        this.force,
        (struck[0] - moving.x) * mass,
        (struck[1] - moving.y) * mass,
        (struck[2] - moving.z) * mass,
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
    models: PropModels,
    body: RAPIER.RigidBody,
    kind: FieldKind,
    unit: number,
    scale: number,
    eddies: Eddies,
    deltaTime: number,
  ): void {
    // A force applied off the center leaves a torque too, which resetForces keeps
    body.resetForces(false);
    body.resetTorques(false);
    const t = body.translation();
    vec3.set(this.point, t.x, t.y, t.z);
    const air = models.at(this.point).air;
    air.velocity(this.air, this.point, WAKE_TURBULENCE, eddies, this.swirl);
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
      air.density(this.point),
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
