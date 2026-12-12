import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { mat3, quat, vec3 } from 'gl-matrix';
import { type PropCluster, radiusOf } from '../../../components/physics/PropCluster';
import type { Flight, LiftFlight, PropPile } from '../../../components/physics/PropPile';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { ballDrag, flightDrag, liftSpeed, peel, quatOf, throwVelocity } from '../propAir';
import { type PropActions, type PropPull, type PropSweep, WAKE_TURBULENCE } from './actions';
import { holdAcceleration } from './hold';
import { kickVelocity } from './kick';
import { type FieldKind, type HoldInput, type KickInput, PropState, ROW_FLOATS } from './protocol';
import type { PropField, PropWorld } from './PropWorld';
import { writeRows } from './rows';

const DOWN: Vec3 = [0, -1, 0];
const UP: Vec3 = [0, 1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
// A pile's props put back into the world a frame, at most: a strike on a large heap spreads its
// cost over frames
const RELEASE_BUDGET = 200;
// How much of a lying leaf's face the air takes hold of, across a heap's leaves (how each lies:
// curled, an edge up, half under its neighbours), spread evenly between these, fixed per leaf.
// Litter's leaves differ: one wind lifts some and not others, and a heap thins out softly
const EXPOSURE_LEAST = 0.6;
const EXPOSURE_MOST = 1.6;
// Metres a second: how fast up a prop a body walking into its heap knocks out leaves
const LIFT_UP = 0.8;
// Of the props one strike lifts out of a pile, how many come back as bodies of their own; the
// rest fly without bodies (PropPile.advance), so a strike's cost does not grow with what it lifts
const LIFTED_BODIES = 16;
// Metres a second: how hard a body walking into a heap shoves what it touches aside
const SHOVE = 1.5;
// Radians: the most a plate landing on a heap leans
const LANDING_TILT = 0.3;
// Metres a second: a plate slower than this, touching something, has come to rest — on the
// ground, on a box or on another plate — and goes into its pile then rather than waiting to sleep
// (a crowd of plates lying on each other keeps waking each other, and would never sleep)
const SETTLED = 0.05;
// A cluster is held together only by what gathers it: it falls apart into the heaps the moment
// the last throw into it lands, its members sliding down the heap's slope at this many metres a
// second
const SLUMP = 0.6;
// A cluster caught by another's pull streams into it from its near side: the share of the pull's
// flight its nearest members take; its farthest take all of it
const STREAM_LEAD = 0.5;

/**
 * The aggregates of the prop fields that heap their plates (PropField.pile): a plate that comes
 * to rest goes into its pile's heaps, and what acts on the props (PropActions) lifts the heaps
 * and strips the clusters, the pile flying what it lifts without bodies or putting it back into
 * the world as bodies. Each cluster rolls as one ball in the world. The props' bodies themselves
 * are PropBodies'.
 */
export class PropPiles {
  // The clusters' balls
  private readonly balls = new Map<PropCluster, RAPIER.RigidBody>();
  private readonly clustersSeen = new Set<PropCluster>();
  private readonly reached: RAPIER.RigidBody[] = [];
  private readonly random = new ParticleRandom(0x9e1e);

  private readonly rotation = mat3.create();
  private readonly orientation = quat.create();
  private readonly point = vec3.create();
  private readonly target = vec3.create();
  private readonly air = vec3.create();
  private readonly swirl = vec3.create();
  private readonly velocity = vec3.create();
  private readonly wind = vec3.create();
  private readonly offset = vec3.create();
  private readonly lean = quat.create();
  private readonly gained = new Float32Array(3);

  constructor(private readonly world: PropWorld) {}

  /** Moves every heaping field's piles on by `deltaTime` under what acts on them. */
  update(actions: PropActions, deltaTime: number): void {
    this.clustersSeen.clear();
    for (const field of this.world.fields.values()) {
      const pile = field.pile;
      if (!pile) continue;
      const bodies = field.bodies;
      const posed = (index: number) =>
        writeRows(
          field.rows,
          index * ROW_FLOATS,
          pile.pose,
          index * 7,
          field.drawScale(index),
          this.rotation,
        );
      this.settleAll(field, pile, bodies, posed);
      for (const pull of actions.pulls) this.pull(field, pile, pull);
      for (const kick of actions.kicks) this.kick(field, pile, kick);
      for (const sweep of actions.sweeps) this.cut(field, pile, sweep);
      if (deltaTime > 0) {
        for (const hold of actions.holds) this.hold(field, pile, hold, deltaTime);
        this.stir(actions, pile, field, deltaTime);
        this.shove(actions, pile, field.unit);
        this.release(pile, field, bodies);
        pile.advance(
          deltaTime,
          Physics.const.GRAVITY * field.unit,
          this.flight(actions, field),
          posed,
        );
        this.clump(field, posed);
      }
    }
    // A cluster that fell apart, or whose field went, takes its ball with it
    for (const [cluster, ball] of this.balls) {
      if (cluster.alive && this.clustersSeen.has(cluster)) continue;
      this.world.freeBall(ball);
      this.balls.delete(cluster);
    }
  }

  // A field's flying props in the air that moves the bodies (PropBodies): the same air, the
  // same drag law (flightDrag, aeroForce at full drag), so a prop flies alike with or without
  // a body of its own
  private flight(actions: PropActions, field: PropField): Flight {
    const unit = field.unit;
    const gravity = Physics.const.GRAVITY * unit;
    const eddies = actions.eddies(unit);
    return (index, position, velocity, dt) => {
      const prop = field.props[index];
      actions.air(this.air, position, WAKE_TURBULENCE, eddies, this.swirl);
      const rate = flightDrag(field.kinds[prop.kind], prop.scale, unit, actions.density(position));
      Physics.Fluid.flyThroughAir(position, velocity, this.air, rate, gravity, dt);
    };
  }

  /** Writes each prop's state byte (PropField.states); how many of its bodies move and sleep. */
  count(field: PropField): { moving: number; sleeping: number } {
    const pile = field.pile;
    let moving = 0;
    let sleeping = 0;
    for (let i = 0; i < field.bodies.length; i++) {
      const body = field.bodies[i];
      const enabled = body.isEnabled();
      const asleep = enabled && body.isSleeping();
      if (enabled) {
        if (asleep) sleeping++;
        else moving++;
      }
      field.states[i] = pile?.inCluster(i)
        ? PropState.CLUSTERED
        : pile?.flies(i)
          ? PropState.FLYING
          : pile?.holds(i)
            ? PropState.PILED
            : !enabled
              ? PropState.DORMANT
              : asleep
                ? PropState.ASLEEP
                : PropState.MOVING;
    }
    return { moving, sleeping };
  }

  // The field's plates that have come to rest go into its pile
  private settleAll(
    field: PropField,
    pile: PropPile,
    bodies: readonly RAPIER.RigidBody[],
    posed: (index: number) => void,
  ): void {
    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      const kind = field.kinds[field.props[i].kind];
      if (!body.isEnabled() || kind.air !== 'plate') continue;
      if (!this.settle(pile, body, kind, field, i)) continue;
      const t = body.translation();
      const r = body.rotation();
      pile.add(i, [t.x, t.y, t.z], [r.x, r.y, r.z, r.w], this.layerOf(kind, field, i));
      body.setEnabled(false);
      posed(i);
    }
  }

  // The props the pile lifted to come back as bodies, at their poses and velocities
  private release(pile: PropPile, field: PropField, bodies: readonly RAPIER.RigidBody[]): void {
    pile.release(RELEASE_BUDGET, (index, velocity, offset) => {
      const body = bodies[index];
      const p = pile.pose.subarray(index * 7, index * 7 + 7);
      body.setTranslation({ x: p[0], y: p[1], z: p[2] }, false);
      body.setRotation({ x: p[3], y: p[4], z: p[5], w: p[6] }, false);
      body.setEnabled(true);
      body.setLinvel(
        { x: velocity[offset], y: velocity[offset + 1], z: velocity[offset + 2] },
        true,
      );
      const spin = (4 * vec3.length(velocity.subarray(offset, offset + 3))) / field.unit;
      body.setAngvel(
        {
          x: spin * (this.random.next() - 0.5),
          y: spin * (this.random.next() - 0.5),
          z: spin * (this.random.next() - 0.5),
        },
        true,
      );
    });
  }

  // A pile's clusters this frame: each ball made or resized to its volume and read back, taking
  // in the field's bodies and the heaps' props it meets; two that touch become one; one that has
  // lain still long enough, with nothing gathering into it, falls into the heaps. Members are
  // posed (`posed`) when the ball moved or they did.
  private clump(field: PropField, posed: (index: number) => void): void {
    const pile = field.pile!;
    const unit = field.unit;
    for (const cluster of [...pile.clusters]) {
      if (!cluster.alive) continue;
      this.clustersSeen.add(cluster);
      const radius = cluster.radius;
      if (radius <= 0) {
        if (pile.now > cluster.gathering) pile.dissolve(cluster);
        continue;
      }
      const mass = this.massOf(field, cluster);
      let ball = this.balls.get(cluster);
      if (!ball) {
        const p = cluster.position;
        const y = Math.max(p[1], cluster.floor + radius);
        ball = this.world.createBall([p[0], y, p[2]], radius, mass, unit);
        this.balls.set(cluster, ball);
      } else if (ball.collider(0).radius() !== radius) {
        this.world.resizeBall(ball, radius, mass);
      }
      // A ball grown into the ground stands on it
      const t = ball.translation();
      if (t.y < cluster.floor + radius) {
        ball.setTranslation({ x: t.x, y: cluster.floor + radius, z: t.z }, true);
      }
      const at = ball.translation();
      const r = ball.rotation();
      const v = ball.linvel();
      vec3.set(cluster.position, at.x, at.y, at.z);
      quat.set(cluster.rotation, r.x, r.y, r.z, r.w);
      vec3.set(cluster.velocity, v.x, v.y, v.z);
      const ground = this.world.castGround([at.x, at.y, at.z], DOWN, radius + 4 * unit);
      if (ground) cluster.floor = ground.point[1];
      this.meet(field, cluster);
      pile.take(cluster);
      if (pile.now >= cluster.gathering) {
        pile.collapse(cluster, SLUMP * unit, Physics.const.GRAVITY * unit);
        continue;
      }
    }
    // Clusters that touch become one, the smaller going into the larger
    const clusters = pile.clusters;
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        const one = clusters[a];
        const other = clusters[b];
        if (vec3.distance(one.position, other.position) >= one.radius + other.radius) continue;
        if (one.volume >= other.volume) pile.merge(one, other);
        else pile.merge(other, one);
        a = -1;
        break;
      }
    }
    for (const cluster of pile.clusters) {
      const ball = this.balls.get(cluster);
      if (cluster.dirty || (ball && !ball.isSleeping())) pile.carry(cluster, posed);
    }
  }

  // The field's plate bodies a cluster's ball meets join it
  private meet(field: PropField, cluster: PropCluster): void {
    const pile = field.pile!;
    const at = cluster.position;
    const reach = new this.world.rapier.Ball(cluster.radius + this.reachOf(field));
    for (const body of this.world.propsIn([at[0], at[1], at[2]], IDENTITY, reach, this.reached)) {
      const owner = this.world.propOf(body);
      if (owner?.field !== field || !body.isEnabled()) continue;
      const index = owner.index;
      const kind = field.kinds[field.props[index].kind];
      if (kind.air !== 'plate') continue;
      const bt = body.translation();
      const br = body.rotation();
      pile.join(
        cluster,
        index,
        [bt.x, bt.y, bt.z],
        [br.x, br.y, br.z, br.w],
        this.layerOf(kind, field, index),
      );
      body.setEnabled(false);
    }
  }

  // A cluster's mass: its members'
  private massOf(field: PropField, cluster: PropCluster): number {
    let mass = 0;
    for (const index of cluster.members) {
      const prop = field.props[index];
      mass += field.kinds[prop.kind].mass * prop.scale ** 3;
    }
    return Math.max(mass, 1e-6);
  }

  // How far from a cluster's surface a plate's center can be and still touch it: half its length
  private reachOf(field: PropField): number {
    let reach = 0;
    for (const kind of field.kinds)
      reach = Math.max(reach, kind.halfExtents[0], kind.halfExtents[2]);
    return reach * field.unit;
  }

  // The height a typical plate of a field adds to its heap
  private typicalLayer(field: PropField): number {
    const kind = field.kinds[field.props[0]?.kind ?? 0];
    return 2 * kind.halfExtents[1] * field.unit * (field.pile?.bulk ?? 1);
  }

  // The height a plate adds to its heap
  private layerOf(kind: FieldKind, field: PropField, index: number): number {
    const bulk = field.pile?.bulk ?? 1;
    return 2 * kind.halfExtents[1] * field.unit * field.props[index].scale * bulk;
  }

  // A kick on a field that heaps its plates moves all of it within its column at once: every
  // heap there lifts whole, the clusters there break up and what flies there flies on, each
  // gaining the kick's velocity, scattered its own way. What a ballistic kick lifts flies
  // without bodies, all of it clear of the air. What flies is kicked before the heaps lift, or
  // what they lift would be kicked twice
  private kick(field: PropField, pile: PropPile, kick: KickInput): void {
    const { base, radius, height, ballistic } = kick;
    const given = (out: Float32Array, offset: number) =>
      kickVelocity(out, offset, kick, this.random);
    pile.kickFlying(
      base,
      radius,
      base[1],
      base[1] + height,
      given,
      ballistic,
      Physics.const.GRAVITY * field.unit,
    );
    this.liftColumn(field, pile, kick, given, () => true, true, {
      individual: ballistic ? 0 : LIFTED_BODIES,
      ballistic,
    });
  }

  // A force field on a field that heaps its plates: what flies in its column it holds, and where
  // it pushes what rests there up harder than gravity holds it down the heaps there lift whole (a
  // body force reaches the bottom of a heap as much as its top), to be held from then on. The
  // clusters' balls it holds as it does any body. One without a core lifting a cluster breaks it
  // up; one with a core keeps gathering the clusters in its column for as long as it lasts —
  // one at its core if there is none — each taking in what its pull brings within its reach.
  private hold(field: PropField, pile: PropPile, hold: HoldInput, deltaTime: number): void {
    const { base, radius, height, rate } = hold;
    const gravity = Physics.const.GRAVITY * field.unit;
    const gained = this.gained;
    const lifts = (position: Vec3 | vec3) => {
      holdAcceleration(gained, 0, hold, position);
      return gained[1] > gravity;
    };
    const kept = this.heldClusters(field, pile, hold);
    this.liftColumn(
      field,
      pile,
      hold,
      (out, offset) => out.fill(0, offset, offset + 3),
      lifts,
      kept.length === 0,
      { individual: LIFTED_BODIES },
    );
    pile.holdFlying(
      base,
      radius,
      base[1],
      base[1] + height,
      (out, offset, position) => holdAcceleration(out, offset, hold, position),
      rate,
      deltaTime,
      gravity,
    );
    const reach = this.reachOf(field);
    for (const cluster of kept) {
      cluster.gathering = Math.max(cluster.gathering, pile.now + hold.seconds);
      this.meet(field, cluster);
      pile.catchFlying(cluster, reach);
    }
    const damped = Math.exp(-rate * deltaTime);
    for (const cluster of pile.clusters) {
      const ball = this.balls.get(cluster);
      if (!ball || !inColumn(hold, cluster.position, cluster.radius)) continue;
      const at = ball.translation();
      holdAcceleration(gained, 0, hold, [at.x, at.y, at.z]);
      const v = ball.linvel();
      ball.setLinvel(
        {
          x: (v.x + gained[0] * deltaTime) * damped,
          y: (v.y + gained[1] * deltaTime) * damped,
          z: (v.z + gained[2] * deltaTime) * damped,
        },
        true,
      );
    }
  }

  // The clusters a hold with a core keeps gathering: those in its column, or one started at its
  // core when there are none
  private heldClusters(field: PropField, pile: PropPile, hold: HoldInput): PropCluster[] {
    if (!(hold.attraction > 0)) return [];
    const kept = pile.clusters.filter(
      (cluster) => cluster.alive && inColumn(hold, cluster.position, cluster.radius),
    );
    if (kept.length > 0) return kept;
    const core = hold.core;
    const floor =
      this.world.castGround(core, DOWN, core[1] - hold.base[1] + 4 * field.unit)?.point[1] ??
      hold.base[1];
    return [pile.gather(core, floor, 0)];
  }

  // Every heap within an upright column whose top `lifts` lifts whole, and, `strip`, every
  // cluster there breaks up, each prop set flying as `flight` says at the velocity `given` gives it
  private liftColumn(
    field: PropField,
    pile: PropPile,
    column: KickInput | HoldInput,
    given: (out: Float32Array, offset: number) => void,
    lifts: (top: Vec3) => boolean,
    strip: boolean,
    flight: LiftFlight,
  ): void {
    const { base, radius, height } = column;
    const low = base[1];
    const high = base[1] + height;
    const horizontal = (p: Vec3 | vec3) => Math.hypot(p[0] - base[0], p[2] - base[2]);
    for (const cluster of strip ? [...pile.clusters] : []) {
      const p = cluster.position;
      const r = cluster.radius;
      if (!cluster.alive || !inColumn(column, p, r) || !lifts([p[0], p[1], p[2]])) continue;
      pile.strip(cluster, () => true, given, flight, field.unit);
    }
    pile.lift(
      base,
      radius,
      (top, below) => {
        if (horizontal(top) > radius || !lifts(top)) return 0;
        // A heap reaching into the column lifts from its top down to the column's floor
        let k = 0;
        for (let p = below(0); p && p[1] >= low; p = below(++k));
        return top[1] < low || below(0)![1] > high ? 0 : Math.max(k, 1);
      },
      given,
      flight,
      field.unit,
    );
  }

  // A pull in a field that heaps its plates gathers them into a cluster at its center: the
  // field's bodies within reach are thrown at it, another cluster within reach streams into it
  // and the heaps within reach lift into it
  private pull(field: PropField, pile: PropPile, pull: PropPull): void {
    const rapier = this.world.rapier;
    const { center, radius, flight } = pull;
    const bodies = this.world
      .propsIn(center, IDENTITY, new rapier.Ball(radius), this.reached)
      .filter((body) => this.world.propOf(body)?.field === field);
    const gathering = this.gather(field, center, radius, bodies.length, flight);
    for (const body of bodies) {
      const t = body.translation();
      vec3.set(this.point, t.x, t.y, t.z);
      gathering.aim(this.target, this.point);
      throwVelocity(
        this.velocity,
        this.point,
        this.target,
        flight,
        Physics.const.GRAVITY * body.gravityScale(),
      );
      body.setLinvel({ x: this.velocity[0], y: this.velocity[1], z: this.velocity[2] }, true);
    }
    // Another cluster within reach flows in from its surface: every member leaves this frame,
    // aimed like the heaps' props, but those facing the center arrive first and the far side
    // last, so the ball draws out into a stream rather than flying as one
    for (const cluster of [...pile.clusters]) {
      if (cluster === gathering.cluster) continue;
      const c = cluster.position;
      const size = cluster.radius;
      const toward = vec3.normalize(this.offset, [center[0] - c[0], 0, center[2] - c[2]]);
      if (Math.hypot(center[0] - c[0], center[2] - c[2]) > radius + size) continue;
      const arrive = (position: Vec3) => {
        const ahead = (position[0] - c[0]) * toward[0] + (position[2] - c[2]) * toward[2];
        const behind = size > 0 ? (size - ahead) / (2 * size) : 1;
        return flight * (STREAM_LEAD + (1 - STREAM_LEAD) * behind);
      };
      pile.strip(
        cluster,
        () => true,
        (out, offset, position) => {
          vec3.set(this.point, position[0], position[1], position[2]);
          gathering.aim(this.target, this.point);
          throwVelocity(
            this.velocity,
            this.point,
            this.target,
            arrive(position),
            Physics.const.GRAVITY * field.unit,
          );
          out.set(this.velocity, offset);
        },
        { individual: 0, into: gathering.cluster, arrive },
        field.unit,
      );
    }
    pile.lift(
      center,
      radius,
      (top) => (Math.hypot(top[0] - center[0], top[2] - center[2]) <= radius ? Infinity : 0),
      (out, offset, position) => {
        vec3.copy(this.point, position);
        gathering.aim(this.target, this.point);
        throwVelocity(
          this.velocity,
          this.point,
          this.target,
          flight,
          Physics.const.GRAVITY * field.unit,
        );
        out.set(this.velocity, offset);
      },
      { individual: 0, into: gathering.cluster, arrive: flight },
      field.unit,
    );
  }

  /**
   * A pull's gathering: the cluster nearest the center within reach, or a new one on the ground
   * under it, kept gathering until the throw lands; and where each prop thrown at it is aimed:
   * its surface, as big as it will be with everything the pull brings in (`thrown` of the
   * field's bodies among it), on the side the prop comes from.
   */
  private gather(
    field: PropField,
    center: vec3,
    radius: number,
    thrown: number,
    flight: number,
  ): Gathering {
    const pile = field.pile!;
    let cluster: PropCluster | undefined;
    let nearest = radius;
    for (const one of pile.clusters) {
      const d = Math.hypot(one.position[0] - center[0], one.position[2] - center[2]);
      if (d <= nearest) {
        nearest = d;
        cluster = one;
      }
    }
    if (!cluster) {
      const up: Vec3 = [center[0], center[1] + radius, center[2]];
      const floor = this.world.castGround(up, DOWN, 4 * radius)?.point[1] ?? center[1];
      cluster = pile.gather([center[0], floor, center[2]], floor, 0);
    }
    cluster.gathering = pile.now + flight;
    let coming = pile.countIn(center as unknown as Vec3, radius) + thrown;
    for (const other of pile.clusters) {
      const d = Math.hypot(other.position[0] - center[0], other.position[2] - center[2]);
      if (other !== cluster && d <= radius + other.radius) coming += other.members.length;
    }
    const size = radiusOf(cluster.volume + coming * pile.volumeOf(this.typicalLayer(field)));
    // A cluster still to be filled stands where its ball will, on the ground
    if (cluster.members.length === 0) cluster.position[1] = cluster.floor + size;
    const at = cluster;
    const random = this.random;
    return {
      cluster,
      // A point of the ball it will be, on the prop's side of it: uniformly through its volume
      // (a share of the radius the cube root of a uniform draw), so what arrives fills it
      aim: (out, from) => {
        const dx = from[0] - at.position[0];
        const dz = from[2] - at.position[2];
        const across = Math.hypot(dx, dz) || 1;
        const rise = 2 * random.next() - 1;
        const flat = Math.sqrt(1 - rise * rise);
        const turn = (random.next() - 0.5) * Math.PI;
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const hx = (dx * cos - dz * sin) / across;
        const hz = (dx * sin + dz * cos) / across;
        const r = size * Math.cbrt(random.next());
        vec3.set(
          out,
          at.position[0] + hx * flat * r,
          at.floor + size + rise * r,
          at.position[2] + hz * flat * r,
        );
      },
    };
  }

  // A sweep through the pile: the clusters it reaches lose what it passes through, the heaps
  // under it each column's props above the deepest it reaches, at the blade's velocity where each
  // was
  private cut(field: PropField, pile: PropPile, sweep: PropSweep): void {
    const { transfer, lift, inside, center, bound, radius } = sweep;
    const struck = (out: Float32Array, offset: number, position: Vec3) => {
      vec3.copy(this.point, position);
      sweep.bladeAt(this.point, this.target, this.velocity);
      out[offset] = this.velocity[0] * transfer;
      out[offset + 1] = this.velocity[1] * transfer + lift * field.unit;
      out[offset + 2] = this.velocity[2] * transfer;
    };
    for (const cluster of [...pile.clusters]) {
      if (vec3.distance(cluster.position, center) >= cluster.radius + bound + radius) continue;
      pile.strip(cluster, inside, struck, { individual: LIFTED_BODIES }, field.unit);
    }
    pile.lift(
      center,
      bound + radius,
      (_, below) => {
        let deepest = -1;
        for (let k = 0, p = below(0); p; p = below(++k)) {
          if (inside(p)) deepest = k;
        }
        return deepest + 1;
      },
      struck,
      { individual: LIFTED_BODIES },
      field.unit,
    );
  }

  // The air over a pile's heaps peels their top props off (propAir.peel: its lift on a plate
  // lying flat against the plate's weight, the law a plate with a body of its own feels on the
  // ground), and drags its clusters' balls and peels their outer shells. A column loses its
  // props one after another, each once the one above it is clear: over `deltaTime` as many as
  // their peel times fill, the last by its chance of fitting. What leaves flies in that air
  // (flyThroughAir) from the speed up the peel gave it.
  private stir(actions: PropActions, pile: PropPile, field: PropField, deltaTime: number): void {
    const unit = field.unit;
    let least = Infinity;
    for (const prop of field.props) {
      const kind = field.kinds[prop.kind];
      if (kind.air === 'plate') least = Math.min(least, liftSpeed(kind, prop.scale));
    }
    // A probe: the best-exposed leaf in a gust at the eddies' full size
    const gusty = 1 + Math.sqrt(3) * WAKE_TURBULENCE;
    if (!actions.mayReach((least * unit) / (Math.sqrt(EXPOSURE_MOST) * gusty))) return;
    const eddies = actions.eddies(unit);
    const windAt = (position: Vec3 | vec3) => {
      actions.air(this.air, position, WAKE_TURBULENCE, eddies, this.swirl);
      return vec3.scale(this.wind, this.air, 1 / unit);
    };
    // How many props leave from the top, each peeled in `timeOf(k)` seconds (k from the top,
    // undefined past the last prop). A prop leaves only on a peel time that fits in what is
    // left: one that does not, or that is no number at all, ends the peel there
    const peeled = (timeOf: (k: number) => number | undefined) => {
      let left = deltaTime;
      for (let k = 0; ; k++) {
        const time = timeOf(k);
        if (time === undefined) return k;
        if (!(time <= left)) return k + (this.random.next() < left / time ? 1 : 0);
        left -= time;
      }
    };
    const kindOf = (index: number) => field.kinds[field.props[index].kind];
    const peelOf = (index: number, position: Vec3 | vec3, exposure = exposureOf(index)) => {
      const kind = kindOf(index);
      if (kind.air !== 'plate') return { time: Infinity, speed: 0 };
      return peel(
        kind,
        field.props[index].scale,
        windAt(position),
        this.layerOf(kind, field, index) / unit,
        actions.density(position),
        exposure,
      );
    };
    const leaves = (out: Float32Array, offset: number, position: Vec3, index: number) => {
      out[offset] = 0;
      out[offset + 1] = peelOf(index, position).speed * unit;
      out[offset + 2] = 0;
    };
    const layer = this.typicalLayer(field);
    const typical = field.props[0];
    for (const cluster of [...pile.clusters]) {
      windAt(cluster.position);
      const ball = this.balls.get(cluster);
      if (ball) {
        const v = ball.linvel();
        vec3.set(this.velocity, v.x, v.y, v.z);
        ballDrag(
          this.offset,
          cluster.radius,
          ball.mass(),
          this.velocity,
          this.air,
          unit,
          deltaTime,
          actions.density(cluster.position),
        );
        ball.applyImpulse({ x: this.offset[0], y: this.offset[1], z: this.offset[2] }, true);
      }
      if (!typical) continue;
      // A shell of the typical prop lying as a typical leaf does, the air at the ball's center
      const shell = peelOf(0, cluster.position, 1);
      const shells = Math.ceil(cluster.radius / layer);
      const depth = peeled((k) => (k < shells ? shell.time : undefined)) * layer;
      if (depth <= 0) continue;
      pile.strip(
        cluster,
        (_, inward) => inward < depth,
        (out, offset) => {
          out[offset] = 0;
          out[offset + 1] = shell.speed * unit;
          out[offset + 2] = 0;
        },
        { individual: LIFTED_BODIES },
        unit,
      );
    }
    pile.lift(
      [0, 0, 0],
      Infinity,
      (top, below, propAt) =>
        peeled((k) => {
          const position = k === 0 ? top : below(k);
          return position && peelOf(propAt(k), position).time;
        }),
      leaves,
      { individual: LIFTED_BODIES },
      unit,
    );
  }

  // What moves the air also takes up room: a heap's props inside a wake's sphere (a foot, the
  // body about the hips) are knocked out of it, with everything above them in their column, at
  // the wake's velocity and shoved aside from its center
  private shove(actions: PropActions, pile: PropPile, unit: number): void {
    for (const source of actions.sources) {
      const center = source.center;
      const radius = source.radius;
      const shoved = (out: Float32Array, offset: number, position: Vec3) => {
        const dx = position[0] - center[0];
        const dz = position[2] - center[2];
        const across = Math.hypot(dx, dz) || 1;
        out[offset] = source.velocity[0] + (dx / across) * SHOVE * unit;
        out[offset + 1] = Math.max(0, source.velocity[1]) + LIFT_UP * unit;
        out[offset + 2] = source.velocity[2] + (dz / across) * SHOVE * unit;
      };
      for (const cluster of [...pile.clusters]) {
        if (vec3.distance(cluster.position, center) >= cluster.radius + radius) continue;
        pile.strip(
          cluster,
          (position) => vec3.distance(position, center) < radius,
          shoved,
          { individual: LIFTED_BODIES },
          unit,
        );
      }
      pile.lift(
        [center[0], center[1], center[2]],
        radius,
        (_, below) => {
          let deepest = -1;
          for (let k = 0, p = below(0); p; p = below(++k)) {
            if (vec3.distance(p, center) < radius) deepest = k;
          }
          return deepest + 1;
        },
        shoved,
        { individual: LIFTED_BODIES },
        unit,
      );
    }
  }

  // Whether a plate at `t` lies on the static ground or on the heap there (`top`): within its own
  // half length of either, as far as one leaning on it stands
  private onGround(
    kind: FieldKind,
    field: PropField,
    t: { x: number; y: number; z: number },
    top: number | undefined,
  ): boolean {
    const reach = Math.max(kind.halfExtents[0], kind.halfExtents[2]) * field.unit;
    if (top !== undefined && t.y - top <= reach) return true;
    return this.world.castGround([t.x, t.y, t.z], DOWN, reach) !== undefined;
  }

  // Whether a plate comes to rest in its pile now: asleep where it lies, or falling onto a heap's
  // top, where it is laid down flat but for a lean
  private settle(
    pile: PropPile,
    body: RAPIER.RigidBody,
    kind: FieldKind,
    field: PropField,
    index: number,
  ): boolean {
    const t = body.translation();
    const half = this.layerOf(kind, field, index) / 2;
    const top = pile.topAt(t.x, t.z);
    const v = body.linvel();
    const resting =
      body.isSleeping() ||
      (Math.hypot(v.x, v.y, v.z) < SETTLED * field.unit && this.world.touching(body));
    // A heap stands on the ground and nothing else: what lies on a box or a character would be
    // left in the air when that moves away, so it rests in a heap only on the ground or a heap
    if (resting) return this.onGround(kind, field, t, top);
    if (top === undefined || t.y - half > top || v.y > 0) return false;
    quatOf(this.orientation, body.rotation());
    vec3.transformQuat(this.point, UP, this.orientation);
    // Face up or down, whichever it is nearer
    const facing = this.point[1] >= 0 ? UP : DOWN;
    quat.rotationTo(this.lean, this.point, facing);
    quat.multiply(this.orientation, this.lean, this.orientation);
    quat.setAxisAngle(
      this.lean,
      vec3.normalize(this.offset, [this.random.next() - 0.5, 0, this.random.next() - 0.5]),
      LANDING_TILT * this.random.next(),
    );
    quat.multiply(this.orientation, this.lean, this.orientation);
    const [x, y, z, w] = this.orientation;
    body.setRotation({ x, y, z, w }, false);
    body.setTranslation({ x: t.x, y: top + half, z: t.z }, false);
    return true;
  }
}

// Whether a ball `r` across at `p` reaches into an upright column
function inColumn(column: KickInput | HoldInput, p: Vec3 | vec3, r: number): boolean {
  const { base, radius, height } = column;
  return (
    Math.hypot(p[0] - base[0], p[2] - base[2]) <= radius + r &&
    p[1] + r >= base[1] &&
    p[1] - r <= base[1] + height
  );
}

// A pull's cluster in one field, and where a prop thrown at it is aimed
interface Gathering {
  cluster: PropCluster;
  aim(out: vec3, from: vec3): void;
}

// A leaf's exposure (EXPOSURE_LEAST..EXPOSURE_MOST), fixed by its index: an integer hash to [0, 1)
function exposureOf(index: number): number {
  let h = Math.imul(index ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return EXPOSURE_LEAST + ((h >>> 0) / 4294967296) * (EXPOSURE_MOST - EXPOSURE_LEAST);
}
