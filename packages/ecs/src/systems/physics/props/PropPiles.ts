import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, vec3 } from 'gl-matrix';
import { type PropCluster, radiusOf } from '../../../components/physics/PropCluster';
import {
  type Flight,
  keeps,
  type LiftFlight,
  type PropPile,
} from '../../../components/physics/PropPile';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { ballDrag, flightDrag, peel, quatOf } from '../propAir';
import type { AirSource } from '../propAir';
import { type PropFacts, type PropSweep, WAKE_TURBULENCE } from './facts';
import { kickVelocity } from './kick';
import type { PropModels } from './models';
import { type FieldKind, type KickInput, PropState } from './protocol';
import type { PropField, PropWorld } from './PropWorld';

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
// The most of a field's props that are bodies of their own at once (dropped, or lifted out of a
// pile and come back as bodies): of what anything lifts, only as many as are left under it come
// back as bodies, for the detail of a few, and the rest fly without (PropPile.advance). The
// bound is on the bodies there are, not on each lift: the fields and the air lift every step,
// and a share of each would grow the bodies without end
const MOST_BODIES = 64;
// Radians: the most a plate landing on a heap leans
const LANDING_TILT = 0.3;
// Metres a second: a plate slower than this, touching something, has come to rest — on the
// ground, on a box or on another plate — and goes into its pile then rather than waiting to sleep
// (a crowd of plates lying on each other keeps waking each other, and would never sleep)
const SETTLED = 0.05;
// A cluster is held together only by what gathers it: it falls apart into the heaps the moment
// its gathering ends, its members sliding down the heap's slope at this many metres a
// second
const SLUMP = 0.6;
// m/s: a flying prop slower than this where a field brings things to rest has come to rest there
const RESTING = 0.1;
// Of gravity: a prop the fields and gravity together accelerate less than this is in balance
const BALANCED = 0.1;

/**
 * The aggregates of the prop fields that heap their plates (PropField.pile): a plate that comes
 * to rest goes into its pile's heaps, and what happens to the props (PropFacts), as the level of
 * physics where each lies answers it (PropModels), lifts the heaps and strips the clusters, the pile flying what it lifts without bodies or putting it back into
 * the world as bodies. Each cluster rolls as one ball in the world. The props' bodies themselves
 * are PropBodies'.
 */
export class PropPiles {
  // The clusters' balls
  private readonly balls = new Map<PropCluster, RAPIER.RigidBody>();
  private readonly clustersSeen = new Set<PropCluster>();
  private readonly reached: RAPIER.RigidBody[] = [];
  private readonly random = new ParticleRandom(0x9e1e);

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
  update(facts: PropFacts, models: PropModels, deltaTime: number): void {
    this.clustersSeen.clear();
    for (const field of this.world.fields.values()) {
      const pile = field.pile;
      if (!pile) continue;
      const posed = (index: number) => field.write(index, pile.pose, index * 7);
      this.settleAll(field, pile, posed);
      for (const kick of facts.kicks) this.kick(field, pile, kick);
      for (const sweep of facts.sweeps) this.cut(field, pile, sweep, models);
      if (deltaTime > 0) {
        for (const cluster of pile.clusters) cluster.pulls.length = 0;
        this.hold(field, pile, facts, models, deltaTime);
        this.holdBalls(pile, facts, deltaTime);
        this.stir(facts, models, pile, field, deltaTime);
        for (const wake of facts.wakes) this.shove(wake, models, pile, field);
        this.release(pile, field);
        pile.advance(
          deltaTime,
          Physics.const.GRAVITY * field.unit,
          this.flight(facts, models, field),
          posed,
        );
        this.clump(field, posed, deltaTime);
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
  private flight(facts: PropFacts, models: PropModels, field: PropField): Flight {
    const unit = field.unit;
    const gravity = Physics.const.GRAVITY * unit;
    const eddies = facts.eddies(unit);
    return (index, position, velocity, dt) => {
      const prop = field.props[index];
      const air = models.at(position).air;
      air.velocity(this.air, position, WAKE_TURBULENCE, eddies, this.swirl);
      const rate = flightDrag(field.kinds[prop.kind], prop.scale, unit, air.density(position));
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
      const enabled = body !== undefined;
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
  private settleAll(field: PropField, pile: PropPile, posed: (index: number) => void): void {
    for (const i of field.live) {
      const body = field.bodies[i]!;
      const kind = field.kinds[field.props[i].kind];
      if (kind.air !== 'plate') continue;
      if (!this.settle(pile, body, kind, field, i)) continue;
      const t = body.translation();
      const r = body.rotation();
      pile.add(i, [t.x, t.y, t.z], [r.x, r.y, r.z, r.w], this.layerOf(kind, field, i));
      this.world.leave(field, i);
      posed(i);
    }
  }

  // The props the pile lifted to come back as bodies, at their poses and velocities
  private release(pile: PropPile, field: PropField): void {
    pile.release(RELEASE_BUDGET, (index, velocity, offset) => {
      const s = index * 7;
      const body = this.world.enter(
        field,
        index,
        pile.pose.subarray(s, s + 3),
        pile.pose.subarray(s + 3, s + 7),
      );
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
  // lain still long enough, with nothing gathering into it, falls into the heaps. Members on
  // their way to their slots move on, drawn by what holds the ball; members are posed (`posed`)
  // when the ball moved or they did.
  private clump(field: PropField, posed: (index: number) => void, deltaTime: number): void {
    const pile = field.pile!;
    const unit = field.unit;
    for (const cluster of [...pile.clusters]) {
      if (!cluster.alive) continue;
      this.clustersSeen.add(cluster);
      if (cluster.members.length === 0 && pile.now > cluster.gathering) {
        pile.dissolve(cluster);
        continue;
      }
      // A cluster with no members yet still has a ball: the fields gathering it carry it to where
      // they carry everything else, which with several fields at once is none of their sources
      const radius = cluster.radius > 0 ? cluster.radius : this.reachOf(field) / 2;
      const mass = this.massOf(field, cluster);
      let ball = this.balls.get(cluster);
      if (!ball) {
        const p = cluster.position;
        const y = Math.max(p[1], cluster.floor + radius);
        ball = this.world.createBall([p[0], y, p[2]], radius, mass, unit);
        this.balls.set(cluster, ball);
        // The collider holds its radius as a float32, and is compared as one: a resize wakes the ball
      } else if (ball.collider(0).radius() !== Math.fround(radius)) {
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
      if (pile.now > cluster.gathering) {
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
    // A ball comes to rest to within far less than can be seen before it sleeps: its members are
    // posed again once it is a prop's thickness from where they were drawn
    const still = this.thinnest(field);
    for (const cluster of pile.clusters) {
      const whole = cluster.drift > still;
      pile.seat(cluster, deltaTime, this.pullOn(cluster, unit), whole ? undefined : posed);
      if (whole) pile.carry(cluster, posed);
    }
  }

  // How hard what holds a cluster draws its members in at its surface, world units a second²:
  // its fields' pull there, gravity's when none holds it
  private pullOn(cluster: PropCluster, unit: number): number {
    const gravity = Physics.const.GRAVITY * unit;
    if (cluster.pulls.length === 0) return gravity;
    const at: Vec3 = [
      cluster.position[0],
      cluster.position[1] + cluster.radius,
      cluster.position[2],
    ];
    const sum = this.gained.fill(0);
    const one = new Float32Array(3);
    for (const pull of cluster.pulls) {
      Physics.Field.accelerationAt(one, 0, pull.law, pull.at, at);
      for (let k = 0; k < 3; k++) sum[k] += one[k];
    }
    return Math.max(gravity, Math.hypot(sum[0], sum[1], sum[2]));
  }

  // The field's plate bodies a cluster's ball meets join it
  private meet(field: PropField, cluster: PropCluster): void {
    const pile = field.pile!;
    const at = cluster.position;
    const within = cluster.radius + this.reachOf(field);
    const gravity = Physics.const.GRAVITY * field.unit;
    const reach = new this.world.rapier.Ball(within);
    for (const body of this.world.propsIn([at[0], at[1], at[2]], IDENTITY, reach, this.reached)) {
      const owner = this.world.propOf(body);
      if (owner?.field !== field) continue;
      const index = owner.index;
      const kind = field.kinds[field.props[index].kind];
      if (kind.air !== 'plate') continue;
      const bt = body.translation();
      const bv = body.linvel();
      if (!keeps(cluster, [bt.x, bt.y, bt.z], [bv.x, bv.y, bv.z], within, gravity)) continue;
      const br = body.rotation();
      pile.join(
        cluster,
        index,
        [bt.x, bt.y, bt.z],
        [br.x, br.y, br.z, br.w],
        this.layerOf(kind, field, index),
      );
      this.world.leave(field, index);
    }
  }

  // How many more of a field's props may come back into the world as bodies (MOST_BODIES)
  private bodiesLeft(field: PropField): number {
    return Math.max(0, MOST_BODIES - field.live.size - (field.pile?.queued ?? 0));
  }

  // The thinnest a field's props are, half through: world units
  private thinnest(field: PropField): number {
    let thinnest = Infinity;
    for (const kind of field.kinds) thinnest = Math.min(thinnest, ...kind.halfExtents);
    return thinnest * field.unit;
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

  // A kick on a field that heaps its plates moves all of it within its region at once: every
  // heap there lifts whole, the clusters there break up and what flies there flies on, each
  // gaining the kick's velocity, scattered its own way. What a ballistic kick lifts flies
  // without bodies, all of it clear of the air. What flies is kicked before the heaps lift, or
  // what they lift would be kicked twice
  private kick(field: PropField, pile: PropPile, kick: KickInput): void {
    const { region, ballistic } = kick;
    const given = (out: Float32Array, offset: number, position: Vec3) =>
      kickVelocity(out, offset, kick, this.random, position);
    // The ground throws what rests on it, not what flies over it
    if (!kick.jolt) pile.kickFlying(region, given, ballistic, Physics.const.GRAVITY * field.unit);
    this.liftColumn(field, pile, region, given, () => true, true, {
      individual: ballistic ? 0 : this.bodiesLeft(field),
      ballistic,
    });
  }

  // The force fields on a field that heaps its plates, as the one field they add up to
  // (PropFacts.field): what flies it holds, and where it frees what rests (PropModel.frees) the
  // heaps lift whole (a body force reaches the bottom of a heap as much as its top), to be held
  // from then on. The clusters' balls it holds as it does any body. Where the field brings what it
  // reaches to rest (its wells) it gathers a cluster — the one its converging sources reach, one
  // started there if there is none — which takes in what comes within its reach and what has come
  // to rest at the well. A cluster no converging source reaches breaks up where the field lifts
  // it. The gathering is renewed step by step, so it ends the step the field is no longer there,
  // however it went (its time up, or taken away).
  private hold(
    field: PropField,
    pile: PropPile,
    facts: PropFacts,
    models: PropModels,
    deltaTime: number,
  ): void {
    const sum = facts.field;
    const { sources } = sum;
    if (sources.length === 0) return;
    const unit = field.unit;
    const gravity = Physics.const.GRAVITY * unit;
    const gained = this.gained;
    const lifts = (position: Vec3 | vec3) => {
      Physics.Field.sample(gained, 0, sum, position);
      return models.at(position).frees(gained, gravity);
    };
    const still = (out: Float32Array, offset: number) => out.fill(0, offset, offset + 3);
    const held: PropCluster[] = [];
    for (const cluster of pile.clusters) {
      if (!cluster.alive) continue;
      for (const source of sources) {
        if (!Physics.Field.converges(source.law)) continue;
        if (reaches(source.region, cluster.position, cluster.radius)) cluster.pulls.push(source);
      }
      if (cluster.pulls.length > 0) held.push(cluster);
    }
    // A cluster is at one well, the nearest of those its sources make; a well takes the nearest
    // of the clusters at it, and one none is at gets a cluster of its own
    const wells = facts.wells(gravity);
    const at = new Map<PropCluster, Physics.Field.Well>();
    for (const candidate of held) {
      let nearest = Infinity;
      for (const well of wells) {
        if (!well.sources.some((i) => candidate.pulls.includes(sources[i]))) continue;
        const away = vec3.distance(candidate.position, well.at);
        if (away < nearest) {
          nearest = away;
          at.set(candidate, well);
        }
      }
    }
    const gathered: [PropCluster, Physics.Field.Well][] = [];
    for (const well of wells) {
      let cluster: PropCluster | undefined;
      let nearest = Infinity;
      for (const [candidate, its] of at) {
        if (its !== well) continue;
        const away = vec3.distance(candidate.position, well.at);
        if (away < nearest) {
          nearest = away;
          cluster = candidate;
        }
      }
      if (!cluster) {
        let low = Infinity;
        for (const i of well.sources) low = Math.min(low, sum.bounds[i][0][1]);
        const floor =
          this.world.castGround(well.at, DOWN, well.at[1] - low + 4 * unit)?.point[1] ?? low;
        cluster = pile.gather(well.at, floor, 0);
        for (const i of well.sources) {
          if (Physics.Field.converges(sources[i].law)) cluster.pulls.push(sources[i]);
        }
        held.push(cluster);
      }
      gathered.push([cluster, well]);
    }
    for (const cluster of [...pile.clusters]) {
      if (!cluster.alive || cluster.pulls.length > 0) continue;
      const p = cluster.position;
      if (!sources.some((source) => reaches(source.region, p, cluster.radius))) continue;
      if (!lifts(p)) continue;
      pile.strip(cluster, () => true, still, { individual: this.bodiesLeft(field) }, unit);
    }
    for (const source of sources) {
      this.liftColumn(field, pile, source.region, still, lifts, false, {
        individual: this.bodiesLeft(field),
      });
    }
    // What has come to rest in the field where the sources of a well reach it is bound to that
    // well: it goes into the well's cluster where it is, however far the last of the way is
    const balanced = BALANCED * gravity;
    const rests = (position: Vec3, pulled: Float32Array) => {
      if (Math.hypot(pulled[0], pulled[1] - gravity, pulled[2]) > balanced) return undefined;
      let nearest = Infinity;
      let bound: PropCluster | undefined;
      for (const [cluster, well] of gathered) {
        if (!well.sources.some((i) => Physics.Field.reaches(sum, i, position))) continue;
        const away = vec3.distance(well.at, position);
        if (away < nearest) {
          nearest = away;
          bound = cluster;
        }
      }
      return bound;
    };
    pile.holdFlying(
      (out, offset, position) => Physics.Field.sample(out, offset, sum, position),
      deltaTime,
      gravity,
      RESTING * unit,
      rests,
    );
    const reach = this.reachOf(field);
    for (const cluster of held) {
      cluster.gathering = Math.max(cluster.gathering, pile.now + deltaTime);
      this.meet(field, cluster);
      pile.catchFlying(cluster, reach, gravity);
    }
  }

  // The force fields move the clusters' balls as they do any body (PropBodies.hold): by a force
  // until the next frame, their motion dying away over `deltaTime`; a ball asleep stays so until
  // the field where it lies is another
  private holdBalls(pile: PropPile, facts: PropFacts, deltaTime: number): void {
    const gained = this.gained;
    for (const cluster of pile.clusters) {
      const ball = this.balls.get(cluster);
      if (!ball) continue;
      ball.resetForces(false);
      const at = ball.translation();
      const rate = Physics.Field.sample(gained, 0, facts.field, [at.x, at.y, at.z]);
      const last = cluster.held;
      if (ball.isSleeping()) {
        if (gained[0] === last[0] && gained[1] === last[1] && gained[2] === last[2]) continue;
        ball.wakeUp();
      }
      vec3.copy(last, gained);
      const mass = ball.mass();
      ball.addForce({ x: gained[0] * mass, y: gained[1] * mass, z: gained[2] * mass }, false);
      if (rate === 0) continue;
      const damped = Math.exp(-rate * deltaTime);
      const v = ball.linvel();
      ball.setLinvel({ x: v.x * damped, y: v.y * damped, z: v.z * damped }, false);
    }
  }

  // Every heap in a region whose top `lifts` lifts whole, from its top down to as deep as the
  // region reaches, and, `strip`, every cluster there breaks up, each prop set flying as `flight`
  // says at the velocity `given` gives it
  private liftColumn(
    field: PropField,
    pile: PropPile,
    region: Physics.Volume.Shape,
    given: (out: Float32Array, offset: number, position: Vec3, index: number) => void,
    lifts: (top: Vec3) => boolean,
    strip: boolean,
    flight: LiftFlight,
  ): void {
    for (const cluster of strip ? [...pile.clusters] : []) {
      const p = cluster.position;
      const r = cluster.radius;
      if (!cluster.alive || !reaches(region, p, r) || !lifts([p[0], p[1], p[2]])) continue;
      pile.strip(cluster, () => true, given, flight, field.unit);
    }
    const [low, high] = Physics.Volume.bounds(region);
    const center: Vec3 = [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2];
    pile.lift(
      center,
      Math.hypot(high[0] - low[0], high[2] - low[2]) / 2,
      (top, below) => {
        if (!lifts(top)) return 0;
        let k = 0;
        for (let p = below(0); p && Physics.Volume.contains(region, p); p = below(++k));
        return k;
      },
      given,
      flight,
      field.unit,
    );
  }

  // A sweep through the pile: the clusters it reaches lose what it passes through, the heaps
  // under it each column's props above the deepest it reaches, and the props flying out of the
  // heaps that it passes through, each struck by the blade where it was (PropModel.strike)
  private cut(field: PropField, pile: PropPile, sweep: PropSweep, models: PropModels): void {
    const { center } = sweep;
    // A prop is struck where any of it meets the blade, so anywhere within its reach of its center
    const reach = this.reachOf(field);
    const inside = (position: Vec3) => sweep.meets(position, reach);
    const bound = sweep.bound + reach;
    const radius = sweep.radius;
    // What flies is struck as it moves; what lies in a heap or a cluster, at rest
    const flying = (out: Float32Array, offset: number, position: Vec3, index: number) => {
      const prop = field.props[index];
      const mass = field.kinds[prop.kind].mass * prop.scale ** 3;
      models.at(position).strike(out, offset, sweep, position, mass, field.unit);
    };
    const struck = (out: Float32Array, offset: number, position: Vec3, index: number) => {
      out.fill(0, offset, offset + 3);
      flying(out, offset, position, index);
    };
    for (const cluster of [...pile.clusters]) {
      if (vec3.distance(cluster.position, center) >= cluster.radius + bound + radius) continue;
      pile.strip(cluster, inside, struck, { individual: this.bodiesLeft(field) }, field.unit);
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
      { individual: this.bodiesLeft(field) },
      field.unit,
    );
    pile.strikeFlying(center, bound + radius, inside, flying, field.unit);
  }

  // The air over a pile's heaps peels their top props off (propAir.peel: its lift on a plate
  // lying flat against the plate's weight, the law a plate with a body of its own feels on the
  // ground), and drags its clusters' balls and peels their outer shells. A column loses its
  // props one after another, each once the one above it is clear: over `deltaTime` as many as
  // their peel times fill, the last by its chance of fitting. What leaves flies in that air
  // (flyThroughAir) from the speed up the peel gave it.
  private stir(
    facts: PropFacts,
    models: PropModels,
    pile: PropPile,
    field: PropField,
    deltaTime: number,
  ): void {
    const unit = field.unit;
    const least = field.leastLift;
    // A probe: the best-exposed leaf in a gust at the eddies' full size
    const gusty = 1 + Math.sqrt(3) * WAKE_TURBULENCE;
    const lifting = (least * unit) / (Math.sqrt(EXPOSURE_MOST) * gusty);
    if (!models.mayReach(lifting)) return;
    const eddies = facts.eddies(unit);
    const windAt = (position: Vec3 | vec3) => {
      models.at(position).air.velocity(this.air, position, WAKE_TURBULENCE, eddies, this.swirl);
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
        models.at(position).air.density(position),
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
          models.at(cluster.position).air.density(cluster.position),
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
        { individual: this.bodiesLeft(field) },
        unit,
      );
    }
    pile.lift(
      [0, 0, 0],
      Infinity,
      (top, below, propAt) =>
        models.at(top).air.mayReach(lifting, top)
          ? peeled((k) => {
              const position = k === 0 ? top : below(k);
              return position && peelOf(propAt(k), position).time;
            })
          : 0,
      leaves,
      { individual: this.bodiesLeft(field) },
      unit,
    );
  }

  // What moves the air also takes up room: a heap's props inside a wake's sphere (a foot, the
  // body about the hips) that it moves (PropModel.pushes) are knocked out of it, with everything
  // above them in their column, as the level where each lies answers it (PropModel.shove)
  private shove(wake: AirSource, models: PropModels, pile: PropPile, field: PropField): void {
    const unit = field.unit;
    const { center, radius } = wake;
    const moved = (position: Vec3 | vec3) =>
      vec3.distance(position, center) < radius && models.at(position).pushes(wake, position);
    const shoved = (out: Float32Array, offset: number, position: Vec3) => {
      out.fill(0, offset, offset + 3);
      models.at(position).shove(out, offset, wake, position, unit);
    };
    for (const cluster of [...pile.clusters]) {
      if (vec3.distance(cluster.position, center) >= cluster.radius + radius) continue;
      pile.strip(cluster, moved, shoved, { individual: this.bodiesLeft(field) }, unit);
    }
    pile.lift(
      [center[0], center[1], center[2]],
      radius,
      (_, below) => {
        let deepest = -1;
        for (let k = 0, p = below(0); p; p = below(++k)) {
          if (moved(p)) deepest = k;
        }
        return deepest + 1;
      },
      shoved,
      { individual: this.bodiesLeft(field) },
      unit,
    );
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

// Whether a ball `r` across at `p` reaches into a region
function reaches(region: Physics.Volume.Shape, p: Vec3 | vec3, r: number): boolean {
  return Physics.Volume.contains(Physics.Volume.inflate(region, r), p);
}

// A leaf's exposure (EXPOSURE_LEAST..EXPOSURE_MOST), fixed by its index: an integer hash to [0, 1)
function exposureOf(index: number): number {
  let h = Math.imul(index ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return EXPOSURE_LEAST + ((h >>> 0) / 4294967296) * (EXPOSURE_MOST - EXPOSURE_LEAST);
}
