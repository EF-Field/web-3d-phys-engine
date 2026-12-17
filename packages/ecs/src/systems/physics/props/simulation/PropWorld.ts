import { loadKernels } from '@kernels/load';
import type { KernelModule } from '@kernels/module';
import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../../../types/types';
import {
  type FieldChange,
  type FieldKind,
  type FieldProp,
  type FieldOutput,
  fieldOutput,
  type Pose,
  type PropTable,
  type PusherState,
  MAX_STEPS,
  POSE_FLOATS,
  STEP,
  type StaticChange,
  type StaticShape,
} from '../protocol';
import { flightDrag, liftSpeed } from '../../propAir';
import { BROADSIDE } from '../models/models';
import { Clearance } from './Clearance';
import { FieldModules } from '../modules/FieldModules';
import type { Walker } from '../modules/shared/solid';

type Rapier = typeof RAPIER;

// Collision groups (rapier InteractionGroups: membership in the high 16 bits, filter in the low).
// A character's pusher shoves the props it walks into; props never push back. Plates (leaves)
// meet everything but one another: loose in the air they hardly touch, and where they lie on each
// other they are a heap or a cluster. Where they crowd, what their many collisions come to is
// worked out for the crowd as a whole (Crowd), not contact by contact. A cluster's
// ball no plate meets as a body: what lands on it goes into it, its momentum with it
// (Clusters.land), which a contact worked out besides would count twice.
const STATIC = 1 << 0;
const CHARACTER = 1 << 1;
const PROP = 1 << 2;
const PLATE = 1 << 3;
const CLUSTER = 1 << 4;
const groups = (membership: number, filter: number) => (membership << 16) | filter;
const STATIC_GROUPS = groups(STATIC, 0xffff);
const PUSHER_GROUPS = groups(CHARACTER, PROP | PLATE | CLUSTER);
const PROP_GROUPS = groups(PROP, STATIC | CHARACTER | PROP | PLATE | CLUSTER);
const CLUSTER_GROUPS = groups(CLUSTER, STATIC | CHARACTER | PROP | CLUSTER);
const PLATE_GROUPS = groups(PLATE, STATIC | CHARACTER | PROP);
const PROP_QUERY = groups(0xffff, PROP | PLATE);
const GROUND_QUERY = groups(0xffff, STATIC);

// The air's resistance to a plate (a leaf) spinning, a second⁻¹; its drag along the flow is
// PropBodies'
const PLATE_SPIN_DAMPING = 2;
const UPRIGHT = { x: 0, y: 0, z: 0, w: 1 };
// A clump of props is mostly air: it loses its motion to it, and rolls reluctantly
const BALL_DAMPING = 1.5;
// Metres a body looks ahead for what it is about to hit (soft CCD): a thin, fast plate reaches
// the surface it would step through before the step that passes it
const CCD_PREDICTION = 0.05;

type AddedField = Omit<Extract<FieldChange, { kind: 'add' }>, 'kind'>;

/** A field of props in the simulation: their bodies, heaps and output. */
export class PropField {
  readonly id: number;
  readonly unit: number;
  readonly kinds: FieldKind[];
  readonly props: FieldProp[];
  // The sweep strike that passes through its props (FieldChange)
  readonly spentStrike: number | undefined;
  // Per prop: its body, while it is in the world on its own. A prop asleep (dormant), in a heap,
  // flying out of one or in a cluster has none: PropWorld makes and frees them (`enter`, `leave`)
  readonly bodies: (RAPIER.RigidBody | undefined)[];
  // Per prop: what it is, its kind at the mass it was last placed with (make)
  readonly made: FieldKind[];
  // The props that have a body
  readonly live = new Set<number>();
  // Per prop: the force fields' acceleration where its body last lay, world units a second², and
  // the one they last moved it by, worked out where the step gives it (PropWorld.lead)
  readonly held: Float32Array;
  readonly forced: Float32Array;
  // Per prop: whether it, a plate in the air, lies packed among others (Crowd)
  readonly packed: Uint8Array;
  // Per prop a blade's blow still carries: how fast it last moved (world units a second), 0 for
  // one no blow carries (carried)
  readonly struck: Float32Array;
  // Those a blow still carries: all whose `struck` is not 0
  readonly thrown = new Set<number>();
  // Per prop: its mass, its kind's at its scale (weigh)
  readonly masses: Float64Array;
  // Per prop: its half extents, world units, at its scale (weigh), three numbers
  readonly halves: Float64Array;
  // Per prop: its face across, world units², at its scale (weigh)
  readonly faces: Float64Array;
  // Per prop: the scale it is drawn at, and its drag rates flying without a body (flightDrag) in
  // a fluid of density 1, broadside to its flow and, after it, tumbling in it: the rate goes as
  // the density
  private readonly drawn: Float64Array;
  readonly drags: Float64Array;
  // World units: how far from its middle a prop of the field's kinds reaches across at most, and
  // half the thickness of the thinnest
  readonly reach: number;
  readonly thinnest: number;
  // What its props do together, if anything
  readonly modules: FieldModules | undefined;
  // The props' poses as last written, in the shared output: a call writes those of the props
  // that moved only (`write`), and lists them for the main thread
  readonly poses: Float32Array;
  readonly states: Uint8Array;
  // m/s: the least air speed that lifts any plate the field has held, at any scale it was placed
  // at (liftSpeed). A bound that only ever falls is still a bound: a probe for whether the air can
  // peel a heap at all
  leastLift = Infinity;
  // Props whose bodies came or went since their states were last written
  readonly rebodied: number[] = [];
  private readonly output: FieldOutput;
  private readonly written: number[] = [];
  private readonly listed: Uint8Array;

  constructor(
    { id, unit, kinds, props, table, spentStrike, modules, output }: AddedField,
    world: ConstructorParameters<typeof FieldModules>[4],
  ) {
    this.id = id;
    this.unit = unit;
    this.kinds = kinds;
    this.props = props;
    this.spentStrike = spentStrike;
    const count = table?.count ?? props.length;
    this.bodies = new Array<RAPIER.RigidBody | undefined>(count).fill(undefined);
    this.held = new Float32Array(count * 3);
    this.forced = new Float32Array(count * 3);
    this.packed = new Uint8Array(count);
    this.struck = new Float32Array(count);
    this.output = fieldOutput(output, count);
    this.poses = this.output.poses;
    this.states = this.output.states;
    this.listed = new Uint8Array(count);
    this.made = props.map((prop) => kinds[prop.kind]);
    for (let index = 0; index < props.length; index++) this.lifts(index);
    this.masses = new Float64Array(count);
    this.halves = new Float64Array(count * 3);
    this.faces = new Float64Array(count);
    this.drawn = new Float64Array(count);
    this.drags = new Float64Array(count * 2);
    if (table) this.weighTable(table);
    else for (let index = 0; index < count; index++) this.weigh(index);
    let length = 0;
    let reach = 0;
    let thinnest = Infinity;
    const take = (x: number, y: number, z: number) => {
      length = Math.max(length, 2 * x, 2 * y, 2 * z);
      reach = Math.max(reach, x, z);
      thinnest = Math.min(thinnest, x, y, z);
    };
    if (table) {
      const { halfExtents: h } = table;
      for (let at = 0; at < 3 * count; at += 3) take(h[at], h[at + 1], h[at + 2]);
    } else {
      for (const { halfExtents } of kinds) take(halfExtents[0], halfExtents[1], halfExtents[2]);
    }
    this.reach = reach * unit;
    this.thinnest = thinnest * unit;
    if (modules) {
      const of = { unit, masses: this.masses, halves: this.halves };
      this.modules = new FieldModules(count, modules, of, length * unit, world, `${id}`);
      if (table) this.modules.release(table);
    }
  }

  /** A blow has struck a prop: it carries it from here on (PropWorld.carried). */
  strike(index: number): void {
    this.struck[index] = Infinity;
    this.thrown.add(index);
  }

  /** A prop is its kind at `mass` kilograms from here on. */
  make(index: number, mass: number): void {
    const kind = this.kinds[this.props[index].kind];
    this.made[index] = mass === kind.mass ? kind : { ...kind, mass };
  }

  /** Works out what a prop at its scale is in each of the numbers kept per prop. */
  weigh(index: number): void {
    const prop = this.props[index];
    const kind = this.made[index];
    const { mass, halfExtents } = kind;
    this.drawn[index] = kind.drawUnit * prop.scale;
    this.drags[index * 2] = flightDrag(kind, prop.scale, this.unit, 1);
    this.drags[index * 2 + 1] = flightDrag(kind, prop.scale, this.unit, 1, true);
    this.masses[index] = mass * prop.scale ** 3;
    for (let k = 0; k < 3; k++) {
      this.halves[index * 3 + k] = halfExtents[k] * this.unit * prop.scale;
    }
    this.faces[index] = 4 * halfExtents[0] * halfExtents[2] * (this.unit * prop.scale) ** 2;
  }

  /** The scale a prop is drawn at. */
  drawnAt(index: number): number {
    return this.drawn[index];
  }

  /**
   * A prop drawn at its own size (FieldKind.drawUnit 1) is `scale` times that from here on, and
   * weighs what that has.
   */
  shrink(index: number, scale: number): void {
    const by = scale / this.drawn[index];
    this.drawn[index] = scale;
    this.masses[index] *= by ** 3;
    for (const at of [2 * index, 2 * index + 1]) this.drags[at] /= by;
    for (let k = 0; k < 3; k++) this.halves[3 * index + k] *= by;
  }

  private weighTable({ count, halfExtents, masses }: PropTable): void {
    const shape = { ...this.kinds[0], halfExtents: [0, 0, 0] as Vec3 };
    for (let index = 0; index < count; index++) {
      shape.mass = masses[index];
      for (let k = 0; k < 3; k++) {
        shape.halfExtents[k] = halfExtents[3 * index + k];
        this.halves[3 * index + k] = shape.halfExtents[k] * this.unit;
      }
      this.drawn[index] = 1;
      this.masses[index] = shape.mass;
      this.drags.fill(flightDrag(shape, 1, this.unit, 1), 2 * index, 2 * index + 2);
    }
  }

  /** Takes a prop at its scale into `leastLift`. */
  lifts(index: number): void {
    const kind = this.made[index];
    if (kind.air === 'plate')
      this.leastLift = Math.min(this.leastLift, liftSpeed(kind, this.props[index].scale));
  }

  /** Writes a prop's pose (position, then quaternion, at `at` in `pose`) at its drawn scale. */
  write(index: number, pose: ArrayLike<number>, at: number): void {
    const poses = this.poses;
    const to = index * POSE_FLOATS;
    poses[to] = pose[at];
    poses[to + 1] = pose[at + 1];
    poses[to + 2] = pose[at + 2];
    poses[to + 3] = pose[at + 3];
    poses[to + 4] = pose[at + 4];
    poses[to + 5] = pose[at + 5];
    poses[to + 6] = pose[at + 6];
    poses[to + 7] = this.drawn[index];
    this.list(index);
  }

  /** Writes a prop's pose at no scale: drawn so, it does not show. */
  clear(index: number): void {
    this.poses.fill(0, index * POSE_FLOATS, (index + 1) * POSE_FLOATS);
    this.list(index);
  }

  /** Writes a prop's state (PropState), listing it for the main thread if it is another. */
  restate(index: number, state: number): void {
    if (this.states[index] === state) return;
    this.states[index] = state;
    const { restated } = this.output;
    restated[++restated[0]] = index;
  }

  /** The states the call changes are listed from here on. */
  beginStates(): void {
    this.output.restated[0] = 0;
  }

  /** Lists the props whose poses the call wrote in the output, for the main thread to copy. */
  publish(): void {
    const { written } = this.output;
    written[0] = this.written.length;
    for (let n = 0; n < this.written.length; n++) {
      const index = this.written[n];
      written[n + 1] = index;
      this.listed[index] = 0;
    }
    this.written.length = 0;
  }

  private list(index: number): void {
    if (this.listed[index]) return;
    this.listed[index] = 1;
    this.written.push(index);
  }
}

/** The prop a body is: its field and its index there. */
export interface PropOwner {
  field: PropField;
  index: number;
}

interface Pusher {
  body: RAPIER.RigidBody;
  // Where the last step left it, and where it is carried to over this call's steps
  from: Vec3 | undefined;
  to: Vec3;
  halfHeight: number;
  radius: number;
}

/**
 * The props' rapier world: a mirror of the static colliders, a kinematic pusher a character
 * body, a dynamic body a prop and the clusters' balls. Each call steps it on by the frame's time,
 * carrying the pushers along, and the props are drawn where the steps left them.
 */
export class PropWorld {
  private readonly statics = new Map<number, RAPIER.Collider>();
  // Whether statics have changed since the last step: rapier's queries see a change only after one
  private staticsPending = false;
  /** Counts the changes of the statics a query sees: what it told before one holds no more. */
  staticsSeen = 0;
  private readonly clearance = new Clearance((x, y, z) => this.distanceToStatics(x, y, z));
  private readonly pushers = new Map<number, Pusher>();
  readonly fields = new Map<number, PropField>();
  // Where everything in the simulation is looked for: whatever searches a population finds the
  // one grid of it here
  readonly index = new SpatialIndex();
  // Each prop body's field and index, by the body's handle
  private readonly owners = new Map<number, PropOwner>();
  private readonly pose = new Float32Array(7);
  private readonly reached: RAPIER.RigidBody[] = [];

  private constructor(
    readonly rapier: Rapier,
    private readonly physics: RAPIER.World,
    readonly kernels: KernelModule,
  ) {}

  static async create(): Promise<PropWorld> {
    const rapier = (await import('@dimforge/rapier3d-simd-compat')).default;
    await rapier.init();
    // Gravity in metres; each body scales it by its field's units per metre
    return new PropWorld(
      rapier,
      new rapier.World({ x: 0, y: -Physics.const.GRAVITY, z: 0 }),
      await loadKernels(),
    );
  }

  applyStatics(changes: readonly StaticChange[]): void {
    if (changes.length > 0) this.staticsPending = true;
    for (const change of changes) {
      const known = this.statics.get(change.id);
      switch (change.kind) {
        case 'add': {
          const collider = this.physics.createCollider(
            this.staticDesc(change.shape).setCollisionGroups(STATIC_GROUPS),
          );
          placeCollider(collider, change.pose);
          collider.setEnabled(change.enabled);
          this.statics.set(change.id, collider);
          break;
        }
        case 'pose':
          if (known) placeCollider(known, change.pose);
          break;
        case 'enable':
          known?.setEnabled(change.enabled);
          break;
        case 'remove':
          if (known) this.physics.removeCollider(known, false);
          this.statics.delete(change.id);
          break;
      }
    }
  }

  /** Brings the pushers to the character bodies there are now, each to be carried to its center. */
  applyPushers(states: readonly PusherState[]): void {
    const seen = new Set<number>();
    for (const state of states) {
      seen.add(state.id);
      let pusher = this.pushers.get(state.id);
      if (pusher && (pusher.halfHeight !== state.halfHeight || pusher.radius !== state.radius)) {
        this.physics.removeRigidBody(pusher.body);
        pusher = undefined;
      }
      if (!pusher) {
        const body = this.physics.createRigidBody(
          this.rapier.RigidBodyDesc.kinematicPositionBased(),
        );
        this.physics.createCollider(
          this.rapier.ColliderDesc.capsule(state.halfHeight, state.radius).setCollisionGroups(
            PUSHER_GROUPS,
          ),
          body,
        );
        pusher = { body, from: undefined, to: state.center, ...state };
        this.pushers.set(state.id, pusher);
      }
      pusher.to = state.center;
      if (pusher.body.isEnabled() !== state.enabled) pusher.body.setEnabled(state.enabled);
    }
    for (const [id, pusher] of this.pushers) {
      if (seen.has(id)) continue;
      this.physics.removeRigidBody(pusher.body);
      this.pushers.delete(id);
    }
  }

  applyField(change: FieldChange): void {
    switch (change.kind) {
      case 'add': {
        const field = new PropField(change, this);
        this.createBodies(field);
        this.fields.set(field.id, field);
        break;
      }
      case 'remove': {
        const field = this.fields.get(change.id);
        if (!field) break;
        for (const index of [...field.live]) this.leave(field, index);
        field.modules?.leave();
        this.fields.delete(change.id);
        break;
      }
      case 'bulk': {
        const modules = this.fields.get(change.id)?.modules;
        if (modules) modules.rows.bulk = change.bulk;
        break;
      }
    }
  }

  /**
   * Puts a prop at `position` / `rotation`, at rest, `scale` times its kind's size (and its mass
   * the kind's times scale³), into the world if it was dormant.
   */
  placeProp(
    field: PropField,
    index: number,
    position: Vec3,
    rotation: [number, number, number, number],
    scale: number,
    mass: number,
    velocity?: ArrayLike<number>,
  ): void {
    field.modules?.remove(index);
    const prop = field.props[index];
    prop.scale = scale;
    prop.dormant = false;
    field.make(index, mass);
    field.weigh(index);
    field.lifts(index);
    this.leave(field, index);
    const body = this.enter(field, index, position, rotation);
    const v = velocity ?? [0, 0, 0];
    body.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /**
   * Puts a prop into the world as a body of its own at `position` / `rotation`, at rest; the one
   * it has if it has one. Its size is its kind's at its scale, its mass the one it was placed with.
   */
  enter(
    field: PropField,
    index: number,
    position: ArrayLike<number>,
    rotation: ArrayLike<number>,
  ): RAPIER.RigidBody {
    const known = field.bodies[index];
    if (known) return known;
    const rapier = this.rapier;
    const physics = this.physics;
    const unit = field.unit;
    const prop = field.props[index];
    const kind = field.made[index];
    const body = physics.createRigidBody(
      rapier.RigidBodyDesc.dynamic()
        .setTranslation(position[0], position[1], position[2])
        .setRotation({ x: rotation[0], y: rotation[1], z: rotation[2], w: rotation[3] })
        .setGravityScale(unit)
        .setAngularDamping(kind.air === 'plate' ? PLATE_SPIN_DAMPING : 0)
        .setSoftCcdPrediction(CCD_PREDICTION * unit),
    );
    const [hx, hy, hz] = kind.halfExtents;
    const size = unit * prop.scale;
    physics.createCollider(
      rapier.ColliderDesc.cuboid(hx * size, hy * size, hz * size)
        .setMass(kind.mass * prop.scale ** 3)
        .setFriction(0.8)
        .setCollisionGroups(kind.air === 'plate' ? PLATE_GROUPS : PROP_GROUPS),
      body,
    );
    this.owners.set(body.handle, { field, index });
    field.bodies[index] = body;
    field.packed[index] = 0;
    field.live.add(index);
    field.rebodied.push(index);
    return body;
  }

  /**
   * Visits the characters' pushers, each an upright capsule (world units) carried from `from` to
   * `to` over this call's steps.
   */
  capsules(visit: (from: Vec3, to: Vec3, halfHeight: number, radius: number) => void): void {
    for (const pusher of this.pushers.values()) {
      if (!pusher.body.isEnabled()) continue;
      visit(pusher.from ?? pusher.to, pusher.to, pusher.halfHeight, pusher.radius);
    }
  }

  /** Visits the characters as solid props meet them, moved by this call of `dt` seconds. */
  walkers(dt: number, visit: (walker: Walker) => void): void {
    this.capsules((from, to, halfHeight, radius) => {
      const vx = (to[0] - from[0]) / dt;
      const vz = (to[2] - from[2]) / dt;
      visit({ center: to, most: halfHeight + radius, radius, vx, vz });
    });
  }

  /**
   * Visits what a plate can run into that only a body of its own answers: the props that are no
   * plates, each as the sphere about it (world units). The ground, a heap, a cluster and a
   * character's capsule a plate without a body meets too (Flight, Heap, Clusters).
   */
  solids(visit: (center: { x: number; y: number; z: number }, radius: number) => void): void {
    for (const field of this.fields.values()) {
      for (const index of field.live) {
        const prop = field.props[index];
        const kind = field.kinds[prop.kind];
        if (kind.air === 'plate') continue;
        const [hx, hy, hz] = kind.halfExtents;
        visit(field.bodies[index]!.translation(), Math.hypot(hx, hy, hz) * field.unit * prop.scale);
      }
    }
  }

  /**
   * Whether the blow that struck a plate still carries it, moving at `speed` (world units a
   * second). Of all that acts on a thing at once, what is far the strongest decides its motion
   * and the rest only trims it: a blade throws a leaf many times harder than any field holds
   * it, so the fields are left out of its motion for as long as the blow's speed is what the
   * air is taking from it: until it has slowed to where it turns broadside (BROADSIDE), or no
   * longer slows, something else moving it by then. From there the fields act on it again.
   */
  carried(field: PropField, index: number, speed: number): boolean {
    const last = field.struck[index];
    if (last === 0) return false;
    if (speed > BROADSIDE * field.unit && speed < last) {
      field.struck[index] = speed;
      return true;
    }
    field.struck[index] = 0;
    field.thrown.delete(index);
    return false;
  }

  /** Takes a prop's body out of the world, if it has one. */
  leave(field: PropField, index: number): void {
    const body = field.bodies[index];
    if (!body) return;
    this.owners.delete(body.handle);
    this.physics.removeRigidBody(body);
    field.bodies[index] = undefined;
    field.live.delete(index);
    field.rebodied.push(index);
  }

  /** Takes a prop out of the world: its body off, the prop dormant. */
  retireProp(field: PropField, index: number): void {
    field.modules?.remove(index);
    this.leave(field, index);
    field.props[index].dormant = true;
    // Its slot may be drawn before the main thread knows: drawn degenerate, it does not show
    field.clear(index);
  }

  /**
   * Steps the world on by `dt` in equal steps no longer than STEP (at most MAX_STEPS of them),
   * each carrying every pusher its share of the way to its center; returns the seconds stepped.
   * `between` runs ahead of every step but the first: a force that depends on where a body is
   * has to be worked out again for the step (lead).
   */
  /** The seconds a step through `dt` simulates: `dt`, up to the most steps a call runs. */
  span(dt: number): number {
    return dt <= 0 ? 0 : Math.min(dt, MAX_STEPS * STEP);
  }

  /**
   * Seconds ahead of a step's start at which a force that depends on where its body is has to be
   * worked out, for a call through `dt`. The solver takes a step in `numSolverIterations` equal
   * parts and gives a force's velocity in each, so over the step the body moves as if it had
   * drifted, been given the whole velocity at once, and drifted on: the force is the field's
   * where that happens. Worked out where the step starts, a force that draws its body back
   * (an attractor's, a spring's) feeds it energy every step.
   */
  lead(dt: number): number {
    if (dt <= 0) return 0;
    const steps = Math.min(MAX_STEPS, Math.ceil(dt / STEP - 1e-6));
    const parts = this.physics.numSolverIterations;
    return (Math.min(dt / steps, STEP) * (parts - 1)) / (2 * parts);
  }

  step(dt: number, between?: () => void): number {
    if (dt <= 0) return 0;
    const physics = this.physics;
    const steps = Math.min(MAX_STEPS, Math.ceil(dt / STEP - 1e-6));
    physics.timestep = Math.min(dt / steps, STEP);
    for (let i = 1; i <= steps; i++) {
      for (const pusher of this.pushers.values()) {
        const to = pusher.to;
        const from = pusher.from;
        // A pusher's first place is set, not travelled to from the origin
        if (!from) {
          pusher.body.setTranslation({ x: to[0], y: to[1], z: to[2] }, true);
          pusher.from = to;
          continue;
        }
        const t = i / steps;
        pusher.body.setNextKinematicTranslation({
          x: from[0] + (to[0] - from[0]) * t,
          y: from[1] + (to[1] - from[1]) * t,
          z: from[2] + (to[2] - from[2]) * t,
        });
      }
      if (i > 1) between?.();
      physics.step();
    }
    if (this.staticsPending) {
      this.staticsPending = false;
      this.staticsSeen++;
      this.clearance.renew();
    }
    for (const pusher of this.pushers.values()) pusher.from = pusher.to;
    return steps * physics.timestep;
  }

  /** Writes the poses of a field's moving bodies, where the last step left them. */
  writeBodies(field: PropField): void {
    const pose = this.pose;
    for (const i of field.live) {
      const body = field.bodies[i]!;
      const t = body.translation();
      const r = body.rotation();
      pose[0] = t.x;
      pose[1] = t.y;
      pose[2] = t.z;
      pose[3] = r.x;
      pose[4] = r.y;
      pose[5] = r.z;
      pose[6] = r.w;
      field.write(i, pose, 0);
    }
  }

  /**
   * A dynamic ball among the props (a clump of them) at `position`, `radius` world units and
   * `mass` kilograms, under gravity in a world of `unit` units a metre. The caller frees it
   * (`freeBall`).
   */
  createBall(position: Vec3, radius: number, mass: number, unit: number): RAPIER.RigidBody {
    const rapier = this.rapier;
    const body = this.physics.createRigidBody(
      rapier.RigidBodyDesc.dynamic()
        .setTranslation(position[0], position[1], position[2])
        .setGravityScale(unit)
        .setLinearDamping(BALL_DAMPING)
        .setAngularDamping(BALL_DAMPING),
    );
    this.physics.createCollider(
      rapier.ColliderDesc.ball(radius)
        .setMass(mass)
        .setFriction(0.9)
        .setCollisionGroups(CLUSTER_GROUPS),
      body,
    );
    return body;
  }

  /** Grows or shrinks a ball made by `createBall`. */
  resizeBall(body: RAPIER.RigidBody, radius: number, mass: number): void {
    const collider = body.collider(0);
    collider.setRadius(radius);
    collider.setMass(mass);
    body.wakeUp();
  }

  freeBall(body: RAPIER.RigidBody): void {
    this.physics.removeRigidBody(body);
  }

  /** Whether a body's collider touches another (a contact with points, not a near miss). */
  touching(body: RAPIER.RigidBody): boolean {
    const physics = this.physics;
    const collider = body.collider(0);
    let touched = false;
    physics.contactPairsWith(collider, (other) => {
      if (touched) return;
      physics.contactPair(collider, other, (manifold) => {
        if (manifold.numContacts() > 0) touched = true;
      });
    });
    return touched;
  }

  /** The prop a body is; undefined for any other body (a clump's ball). */
  propOf(body: RAPIER.RigidBody): PropOwner | undefined {
    return this.owners.get(body.handle);
  }

  /**
   * The prop bodies whose colliders meet `shape` placed at `position` / `rotation`, into `out`.
   * They are collected first because a body cannot be changed while the query runs: rapier holds
   * the world borrowed then, and the error a change raises inside its callback is lost.
   */
  propsIn(
    position: ArrayLike<number>,
    rotation: { x: number; y: number; z: number; w: number },
    shape: RAPIER.Shape,
    out: RAPIER.RigidBody[],
  ): RAPIER.RigidBody[] {
    out.length = 0;
    this.physics.intersectionsWithShape(
      { x: position[0], y: position[1], z: position[2] },
      rotation,
      shape,
      (collider) => {
        const body = collider.parent();
        if (body) out.push(body);
        return true;
      },
      undefined,
      PROP_QUERY,
    );
    return out;
  }

  /** The props of `field` whose bodies meet `shape` about `position`. */
  propsOf(field: PropField, position: ArrayLike<number>, shape: RAPIER.Shape): number[] {
    const found: number[] = [];
    for (const body of this.propsIn(position, UPRIGHT, shape, this.reached)) {
      const owner = this.propOf(body);
      if (owner?.field === field) found.push(owner.index);
    }
    return found;
  }

  /**
   * The first static surface along the ray from `origin` in the unit direction `direction`,
   * within `maxDistance` world units: where, and its normal.
   */
  castGround(
    origin: ArrayLike<number>,
    direction: Vec3,
    maxDistance: number,
  ): { point: Vec3; normal: Vec3 } | undefined {
    const ray = new this.rapier.Ray(
      { x: origin[0], y: origin[1], z: origin[2] },
      { x: direction[0], y: direction[1], z: direction[2] },
    );
    const hit = this.physics.castRayAndGetNormal(ray, maxDistance, true, undefined, GROUND_QUERY);
    if (!hit) return undefined;
    const t = hit.timeOfImpact;
    return {
      point: [
        origin[0] + direction[0] * t,
        origin[1] + direction[1] * t,
        origin[2] + direction[2] * t,
      ],
      normal: [hit.normal.x, hit.normal.y, hit.normal.z],
    };
  }

  /**
   * World units about `point` in which nothing static lies: never more than there are, and none
   * while a change of the statics is still to be seen. Holds until `staticsSeen` changes.
   */
  clearOf(point: Vec3): number {
    return this.staticsPending ? 0 : this.clearance.at(point);
  }

  private distanceToStatics(x: number, y: number, z: number): number {
    const at = { x, y, z };
    const near = this.physics.projectPoint(at, true, undefined, GROUND_QUERY);
    if (!near) return Infinity;
    return near.isInside ? 0 : Math.hypot(near.point.x - x, near.point.y - y, near.point.z - z);
  }

  // The number of colliders in the world
  get colliderCount(): number {
    return this.physics.colliders.len();
  }

  free(): void {
    this.physics.free();
    this.statics.clear();
    this.pushers.clear();
    this.fields.clear();
    this.index.clear();
    this.owners.clear();
  }

  private createBodies(field: PropField): void {
    if (this.physics.lengthUnit !== field.unit) {
      this.physics.lengthUnit = field.unit;
      this.clearance.renew(field.unit);
    }
    field.props.forEach((prop, index) => {
      if (!prop.dormant) this.enter(field, index, prop.position, prop.rotation);
    });
  }

  private staticDesc(shape: StaticShape): RAPIER.ColliderDesc {
    const rapier = this.rapier;
    switch (shape.kind) {
      case 'mesh':
        return rapier.ColliderDesc.trimesh(shape.positions, shape.indices);
      case 'box':
        return rapier.ColliderDesc.cuboid(
          shape.halfExtents[0],
          shape.halfExtents[1],
          shape.halfExtents[2],
        );
      case 'plane':
        return new rapier.ColliderDesc(new rapier.HalfSpace({ x: 0, y: 1, z: 0 }));
    }
  }
}

function placeCollider(collider: RAPIER.Collider, pose: Pose): void {
  collider.setTranslation({ x: pose[0], y: pose[1], z: pose[2] });
  collider.setRotation({ x: pose[3], y: pose[4], z: pose[5], w: pose[6] });
}
