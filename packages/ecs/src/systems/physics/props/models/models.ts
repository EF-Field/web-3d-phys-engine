import type { KernelModule } from '@kernels/module';
import { vec3 } from 'gl-matrix';
import type { PhysicsLevel } from '../../../../components/physics/PhysicsZoneComponent';
import {
  SIMPLE_PHYSICS,
  type SimplePhysicsConfig,
} from '../../../../components/physics/SimplePhysicsComponent';
import type { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import { levelAt, type PlacedZone } from '../../physicsZones';
import type { AirSource } from '../../propAir';
import { type PropAir, SimpleAir, SimulatedAir } from './air';
import type { PropFacts, PropSweep } from '../facts/facts';
import type { PropInput } from '../protocol';

// What of their relative speed along the contact a leaf keeps off a blade or a limb: a leaf is
// limp and soaks up a blow
export const LEAF_RESTITUTION = 0.2;
/**
 * m/s: a plate slower than this through the air has turned broadside to it, which is how one
 * flies without a body (flightDrag). A faster one, struck or thrown, is still tumbling: how it
 * lies to the air decides how far it goes, and the blow that threw it is all that moves it.
 */
export const BROADSIDE = 2;
// Kinetic friction of a leaf against a blade or a limb, and static friction of litter on litter
const CONTACT_FRICTION = 0.4;
const LITTER_FRICTION = 0.6;

/** A velocity a model writes, at `offset`: a prop's own as it is now, replaced by what it gains. */
type VelocityOut = { [k: number]: number };

/**
 * How one level of physics answers what happens to a loose prop (PropFacts): the air it moves
 * in, and what a blade, a body passing and a force field do to it. The modules (PropModule) and PropBodies keep
 * the props and carry out the answers; each prop is answered by the model of the level where it
 * lies (PropModels.at).
 */
export interface PropModel {
  readonly level: PhysicsLevel;
  readonly air: PropAir;
  /**
   * The velocity a blade's sweep leaves a prop of `mass` kg at `position` with: `out` at `offset`
   * holds its velocity now (none for one lying in a heap or a cluster) and takes the new one;
   * `unit` world units a metre.
   */
  strike(
    out: VelocityOut,
    offset: number,
    sweep: PropSweep,
    position: Vec3 | vec3,
    mass: number,
    unit: number,
  ): void;
  /** Whether a body part passing (`wake`) moves a prop lying at `position` within it. */
  pushes(wake: AirSource, position: Vec3 | vec3): boolean;
  /** The velocity a body part passing leaves a prop at `position` within it with, as `strike`. */
  shove(
    out: VelocityOut,
    offset: number,
    wake: AirSource,
    position: Vec3 | vec3,
    unit: number,
  ): void;
  /**
   * Whether a body force of `acceleration` (world units) frees a prop lying in a heap from it,
   * under `gravity`.
   */
  frees(acceleration: ArrayLike<number>, gravity: number): boolean;
}

/**
 * Simple physics: outcomes set by coefficients that look right (SimplePhysicsConfig). A blade
 * carries what it hits on at its move's share of its speed and throws it up; a body knocks what
 * it walks into up and aside at set speeds; a force field lifts a heap where it pulls up harder
 * than gravity.
 */
export class SimplePropModel implements PropModel {
  readonly level = 'simple';
  readonly air: SimpleAir;
  config: SimplePhysicsConfig = SIMPLE_PHYSICS;
  private readonly velocity = vec3.create();
  private readonly target = vec3.create();
  private readonly point = vec3.create();

  constructor(facts: PropFacts, kernels: KernelModule) {
    this.air = new SimpleAir(facts, kernels);
  }

  strike(
    out: VelocityOut,
    offset: number,
    sweep: PropSweep,
    position: Vec3 | vec3,
    _mass: number,
    unit: number,
  ): void {
    const { transfer, lift } = this.config.sweep[sweep.tier];
    sweep.bladeAt(vec3.copy(this.point, position), this.target, this.velocity);
    out[offset] = this.velocity[0] * transfer;
    out[offset + 1] = this.velocity[1] * transfer + lift * unit;
    out[offset + 2] = this.velocity[2] * transfer;
  }

  pushes(): boolean {
    return true;
  }

  shove(out: VelocityOut, offset: number, wake: AirSource, position: Vec3 | vec3, unit: number) {
    const { center, velocity } = wake;
    const { aside, up } = this.config.shove;
    const dx = position[0] - center[0];
    const dz = position[2] - center[2];
    const across = Math.hypot(dx, dz) || 1;
    out[offset] = velocity[0] + (dx / across) * aside * unit;
    out[offset + 1] = Math.max(0, velocity[1]) + up * unit;
    out[offset + 2] = velocity[2] + (dz / across) * aside * unit;
  }

  frees(acceleration: ArrayLike<number>, gravity: number): boolean {
    return acceleration[1] > gravity;
  }
}

/**
 * Simulated physics: momentum moves the props. A blade and a body part hit a prop as one body
 * hits another (collide): along the contact what the prop's speed toward it was, less what it
 * keeps (its restitution), shared by their masses, and across it what friction carries; a force
 * field frees a heap's prop where it beats the prop's weight or, sideways, the friction its
 * weight holds it with. The air is the scene's simulated air (SimulatedAir).
 */
export class SimulatedPropModel implements PropModel {
  readonly level = 'simulated';
  readonly air: SimulatedAir;
  private readonly velocity = vec3.create();
  private readonly target = vec3.create();
  private readonly point = vec3.create();
  private readonly along = vec3.create();
  private readonly normal = vec3.create();

  constructor(facts: PropFacts, kernels: KernelModule) {
    this.air = new SimulatedAir(facts, kernels);
  }

  // The blade meets the prop across itself: the contact's normal is the way the blade moves
  // across its length, and what moves along its length slides
  strike(out: VelocityOut, offset: number, sweep: PropSweep, position: Vec3 | vec3, mass: number) {
    sweep.bladeAt(vec3.copy(this.point, position), this.target, this.velocity, this.along);
    const normal = vec3.scaleAndAdd(
      this.normal,
      this.velocity,
      this.along,
      -vec3.dot(this.velocity, this.along),
    );
    if (!(vec3.length(normal) > 0)) return;
    vec3.normalize(normal, normal);
    const relative = this.velocity;
    for (let k = 0; k < 3; k++) relative[k] -= out[offset + k];
    collide(out, offset, relative, normal, sweep.mass, mass);
  }

  // A body part pushes only what it moves into
  pushes(wake: AirSource, position: Vec3 | vec3): boolean {
    vec3.subtract(this.normal, position, wake.center);
    return vec3.dot(wake.velocity, this.normal) > 0;
  }

  // A body outweighs a prop many times over: its own motion is all that counts
  shove(out: VelocityOut, offset: number, wake: AirSource, position: Vec3 | vec3) {
    vec3.subtract(this.normal, position, wake.center);
    if (!(vec3.length(this.normal) > 0)) return;
    vec3.normalize(this.normal, this.normal);
    const relative = this.velocity;
    for (let k = 0; k < 3; k++) relative[k] = wake.velocity[k] - out[offset + k];
    collide(out, offset, relative, this.normal, Infinity, 0);
  }

  frees(acceleration: ArrayLike<number>, gravity: number): boolean {
    const weight = gravity - acceleration[1];
    if (weight < 0) return true;
    return Math.hypot(acceleration[0], acceleration[2]) > LITTER_FRICTION * weight;
  }
}

/**
 * A prop moving at `out` (at `offset`) hit by a body of `mass` kg (Infinity: one far heavier) at
 * `relative` to it, through a contact of unit `normal`: along the normal the prop gains
 * (1 + e)·M/(M + m) of their closing speed, across it friction carries it toward the body's
 * motion by at most μ of that impulse and never past moving with it.
 */
function collide(
  out: VelocityOut,
  offset: number,
  relative: vec3,
  normal: vec3,
  mass: number,
  propMass: number,
): void {
  const closing = vec3.dot(relative, normal);
  if (!(closing > 0)) return;
  const share = Number.isFinite(mass) ? mass / (mass + propMass) : 1;
  const along = (1 + LEAF_RESTITUTION) * share * closing;
  let sx = relative[0] - closing * normal[0];
  let sy = relative[1] - closing * normal[1];
  let sz = relative[2] - closing * normal[2];
  const sliding = Math.hypot(sx, sy, sz);
  const carried = sliding > 0 ? Math.min(CONTACT_FRICTION * along, share * sliding) / sliding : 0;
  sx *= carried;
  sy *= carried;
  sz *= carried;
  out[offset] += along * normal[0] + sx;
  out[offset + 1] += along * normal[1] + sy;
  out[offset + 2] += along * normal[2] + sz;
}

/**
 * The models of the levels a call's zones ask for, and which works out each place: the level of
 * the highest zone a point lies in, `simple` where none does. The simulated model comes with the
 * scene's simulated air and goes with it: a simulated zone without that air holds nowhere.
 */
export class PropModels {
  readonly simple: SimplePropModel;
  simulated: SimulatedPropModel | undefined;
  private zones: PlacedZone[] = [];

  constructor(
    private readonly facts: PropFacts,
    private readonly kernels: KernelModule,
  ) {
    this.simple = new SimplePropModel(facts, kernels);
  }

  /** Takes a call's zones and air in, after the facts took theirs. */
  take(input: PropInput): void {
    this.simple.config = input.simple;
    if (input.flow) {
      this.simulated ??= new SimulatedPropModel(this.facts, this.kernels);
      this.simulated.air.renew(input.flow);
    } else {
      this.simulated?.air.release();
      this.simulated = undefined;
    }
    this.zones = input.zones.filter((zone) => zone.level === 'simple' || this.simulated);
  }

  /** The model that works out what happens at `point`. */
  at(point: Vec3 | vec3): PropModel {
    return levelAt(this.zones, point) === 'simulated' ? this.simulated! : this.simple;
  }

  /**
   * Adds to `scope` the ground under every place where the air of any level may move at `speed`
   * (world units a second) or faster.
   */
  stirs(speed: number, scope: Scope): void {
    this.simple.air.stirs(speed, scope);
    this.simulated?.air.stirs(speed, scope);
  }

  /** Whether the air of any level may move at `speed` (world units a second) anywhere. */
  mayReach(speed: number): boolean {
    return this.simple.air.mayReach(speed) || (this.simulated?.air.mayReach(speed) ?? false);
  }
}
