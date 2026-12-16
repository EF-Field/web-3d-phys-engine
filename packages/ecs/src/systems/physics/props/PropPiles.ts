import { Physics } from '@physics';
import type RAPIER from '@dimforge/rapier3d-simd-compat';
import { quat, type ReadonlyVec3, vec3 } from 'gl-matrix';
import { type PropCluster, radiusOf } from '../../../components/physics/PropCluster';
import { Scope } from '../../../core/spatial/Scope';
import type { SpatialGrid } from '../../../core/spatial/SpatialGrid';
import {
  lands,
  type LiftFlight,
  type PropPile,
  REPOSE,
} from '../../../components/physics/PropPile';
import type { Vec3 } from '../../../types/types';
import { ParticleRandom } from '../../rendering/particles/random';
import { ballDrag, flightDrag, peel, quatOf } from '../propAir';
import type { AirSource } from '../propAir';
import { type PropFacts, type PropSweep, WAKE_TURBULENCE } from './facts';
import { segmentDistance } from './hull';
import { kickVelocity } from './kick';
import { BROADSIDE, LEAF_RESTITUTION, type PropModels } from './models';
import { FieldRows } from './fieldRows';
import { PropFlight } from './flight';
import { type FieldKind, type KickInput, PropState } from './protocol';
import { type PropField, type PropWorld, SWARM_CELL } from './PropWorld';

const DOWN: Vec3 = [0, -1, 0];
const UP: Vec3 = [0, 1, 0];
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
// How far to the side a load on packed grains reaches for each unit of depth it is passed on:
// the slope of the wedge that gives way under it, 45° less half the grains' angle of friction,
// which is the angle a heap of them stands at (REPOSE)
const SPREAD = Math.tan(Math.PI / 4 - Math.atan(REPOSE) / 2);
// A pile's props put back into the world a frame, at most: a strike on a large heap spreads its
// cost over frames
const RELEASE_BUDGET = 200;
// How much of a lying leaf's face the air takes hold of, across a heap's leaves (how each lies:
// curled, an edge up, half under its neighbours), spread evenly between these, fixed per leaf.
// Litter's leaves differ: one wind lifts some and not others, and a heap thins out softly
const EXPOSURE_LEAST = 0.6;
const EXPOSURE_MOST = 1.6;
// Radians: the most a plate landing on a heap leans
const LANDING_TILT = 0.3;
// Metres a second: a plate slower than this, touching something, has come to rest — on the
// ground, on a box or on another plate — and goes into its pile then rather than waiting to sleep
// (a crowd of plates lying on each other keeps waking each other, and would never sleep)
const SETTLED = 0.05;
// Metres a second packed plates slide over one another at. A cluster is held together only by
// what gathers it: it falls apart into the heaps the moment its gathering ends, its members
// sliding down the heap's slope that fast; and its members close a gap in it that fast
const SLUMP = 0.6;
// m/s: a prop slower than this, lying against a cluster's ball or held in the air by the fields,
// has come to rest
const RESTING = 0.1;
// Of gravity: a prop the fields and gravity together accelerate less than this is in balance
const BALANCED = 0.1;
// Metres: a plate this near a thing it can run into (PropWorld.solids) is a body of its own, and
// one twice as far from every one flies without. Between the two it stays what it is.
const CONTACT_RANGE = 0.5;
// How many plates within a plate's length of space lie on one another
const PACKED = 4;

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
  private readonly flight: PropFlight;
  private readonly fields: FieldRows;
  // swarm's plates and cells, a step's worth, kept for the next to fill
  private swarmPlates = new Int32Array(0);
  private swarmCells = new Int32Array(0);
  private swarmClose = new Uint8Array(0);
  // Per cell of the flying props' grid: which of the swarm's cells it is, in the swarm marked
  private swarmSlots = new Int32Array(0);
  private swarmMarks = new Int32Array(0);
  private swarmMark = 0;
  private swarmCrowds = new Uint8Array(0);
  private swarmMasses = new Float64Array(0);
  private swarmPlaces = new Float64Array(0);
  private swarmVelocities = new Float64Array(0);
  private swarmSums = new Float64Array(0);

  private readonly orientation = quat.create();
  private readonly point = vec3.create();
  private readonly target = vec3.create();
  private readonly air = vec3.create();
  private readonly swirl = vec3.create();
  private readonly velocity = vec3.create();
  private readonly wind = vec3.create();
  private readonly offset = vec3.create();
  private readonly lean = quat.create();
  private readonly along = vec3.create();
  private readonly way = vec3.create();
  // A blow's driven members and the way each goes (blow), by place among the members
  private drove = new Uint8Array(0);
  private ways = new Float32Array(0);
  private readonly normal = vec3.create();
  private readonly gained = new Float32Array(3);
  // Where the action at hand reaches, filled anew for each
  private readonly where = new Scope();

  /** Milliseconds the last update spent in each of its stages, over every field. */
  readonly spent: Record<string, number> = {};

  constructor(private readonly world: PropWorld) {
    this.flight = new PropFlight(world.kernels);
    this.fields = new FieldRows(world.kernels);
  }

  private timed(stage: string, run: () => void): void {
    const start = performance.now();
    run();
    this.spent[stage] = (this.spent[stage] ?? 0) + performance.now() - start;
  }

  /** Moves every heaping field's piles on by `deltaTime` under what acts on them. */
  update(facts: PropFacts, models: PropModels, deltaTime: number): void {
    this.clustersSeen.clear();
    this.world.index.step();
    for (const stage in this.spent) this.spent[stage] = 0;
    for (const field of this.world.fields.values()) {
      const pile = field.pile;
      if (!pile) continue;
      const posed = (index: number) => field.write(index, pile.pose, index * 7);
      this.timed('settle', () => this.settleAll(field, pile, facts, models, posed));
      for (const kick of facts.kicks) this.kick(field, pile, kick);
      this.timed('cut', () => {
        for (const sweep of facts.sweeps) this.cut(field, pile, sweep, models);
      });
      if (deltaTime > 0) {
        for (const cluster of pile.clusters) cluster.pulls.length = 0;
        this.timed('hold', () => {
          this.hold(field, pile, facts, models, deltaTime);
          this.holdBalls(pile, facts, deltaTime);
        });
        this.timed('stir', () => this.stir(facts, models, pile, field, deltaTime));
        this.timed('shove', () => {
          for (const wake of facts.wakes) this.shove(wake, models, pile, field);
        });
        this.timed('embody', () => {
          this.release(pile, field);
          this.embody(field, pile);
        });
        this.timed('advance', () => {
          pile.advance(
            deltaTime,
            Physics.const.GRAVITY * field.unit,
            (batch, dt) => this.flight.step(facts, models, field, batch, dt),
            posed,
            (x, y, z) => facts.sees(x, y, z, field.unit),
            (batch, decay) => this.flight.turn(batch, decay),
          );
        });
        this.timed('meet', () => this.meet(field, pile, deltaTime));
        this.timed('clump', () => this.clump(field, posed, deltaTime));
        this.timed('swarm', () => this.swarm(field, pile, deltaTime));
      }
    }
    // A cluster that fell apart, or whose field went, takes its ball with it
    for (const [cluster, ball] of this.balls) {
      if (cluster.alive && this.clustersSeen.has(cluster)) continue;
      this.world.freeBall(ball);
      this.balls.delete(cluster);
    }
  }

  /** How a field's plates flying without bodies fare (FieldStats). */
  flightOf(field: PropField): { carried: number; packed: number; slow: number; speed: number } {
    const flight = { carried: 0, packed: 0, slow: 0, speed: 0 };
    let n = 0;
    field.pile?.drifting((index, velocity, v) => {
      const x = velocity[v];
      const y = velocity[v + 1];
      const z = velocity[v + 2];
      const speed = Math.sqrt(x * x + y * y + z * z) / field.unit;
      if (field.struck[index] !== 0) flight.carried++;
      if (field.packed[index]) flight.packed++;
      if (speed < RESTING) flight.slow++;
      flight.speed += speed;
      n++;
    });
    if (n > 0) flight.speed /= n;
    return flight;
  }

  /**
   * Writes the states the call changed (PropField.restate): how many of the field's bodies move
   * and sleep. Only a body falls asleep or wakes, and every other prop says so when it becomes
   * something else (PropPile.restated, PropField.rebodied), so only those are looked at.
   */
  count(field: PropField): { moving: number; sleeping: number } {
    let sleeping = 0;
    field.beginStates();
    for (const i of field.live) {
      const state = this.stateOf(field, i);
      if (state === PropState.ASLEEP) sleeping++;
      field.restate(i, state);
    }
    for (const i of field.rebodied) field.restate(i, this.stateOf(field, i));
    field.rebodied.length = 0;
    const restated = field.pile?.restated ?? [];
    for (const i of restated) field.restate(i, this.stateOf(field, i));
    restated.length = 0;
    return { moving: field.live.size - sleeping, sleeping };
  }

  private stateOf(field: PropField, index: number): number {
    const { pile } = field;
    if (pile?.inCluster(index)) return PropState.CLUSTERED;
    if (pile?.flies(index)) return PropState.FLYING;
    if (pile?.holds(index)) return PropState.PILED;
    const body = field.bodies[index];
    if (!body) return PropState.DORMANT;
    return body.isSleeping() ? PropState.ASLEEP : PropState.MOVING;
  }

  // The field's plates that have come to rest go into its pile, but where the force fields would
  // lift them out of it again at once (PropModel.frees)
  private settleAll(
    field: PropField,
    pile: PropPile,
    facts: PropFacts,
    models: PropModels,
    posed: (index: number) => void,
  ): void {
    const sum = facts.field;
    const gravity = Physics.const.GRAVITY * field.unit;
    for (const i of field.live) {
      const body = field.bodies[i]!;
      const kind = field.kinds[field.props[i].kind];
      if (kind.air !== 'plate') continue;
      if (!this.settle(pile, body, kind, field, i)) continue;
      const t = body.translation();
      if (sum.sources.length > 0) {
        const at: Vec3 = [t.x, t.y, t.z];
        Physics.Field.sample(this.gained, 0, sum, at);
        if (models.at(at).frees(this.gained, gravity)) continue;
      }
      const r = body.rotation();
      pile.add(i, [t.x, t.y, t.z], [r.x, r.y, r.z, r.w], this.layerOf(kind, field, i));
      this.world.leave(field, i);
      posed(i);
    }
  }

  // The props the pile lifted to come back as bodies, at their poses and velocities
  private release(pile: PropPile, field: PropField): void {
    pile.release(RELEASE_BUDGET, (index, velocity, offset) =>
      this.enter(field, pile, index, velocity, offset),
    );
  }

  // A prop the pile holds comes into the world as a body, at its pose there and `velocity`
  private enter(
    field: PropField,
    pile: PropPile,
    index: number,
    velocity: ArrayLike<number>,
    offset: number,
  ): void {
    const s = index * 7;
    const body = this.world.enter(
      field,
      index,
      pile.pose.subarray(s, s + 3),
      pile.pose.subarray(s + 3, s + 7),
    );
    const [x, y, z] = [velocity[offset], velocity[offset + 1], velocity[offset + 2]];
    body.setLinvel({ x, y, z }, true);
    const spin = (4 * Math.hypot(x, y, z)) / field.unit;
    body.setAngvel(
      {
        x: spin * (this.random.next() - 0.5),
        y: spin * (this.random.next() - 0.5),
        z: spin * (this.random.next() - 0.5),
      },
      true,
    );
  }

  // A plate in the air is a body of its own only where that tells: near a prop that is no plate
  // (PropWorld.solids), which it can run into, unless a blade's blow still carries it
  // (PropWorld.carried: what it runs into then turns it little). One with a body
  // keeps it while it tumbles faster than BROADSIDE. Anywhere else it meets the ground, a heap, a cluster, a character (meet) and the other plates, all
  // of which the pile answers for a plate that flies without a body, at a fraction of what a
  // body costs. So how many bodies there are goes by how many plates are about the things in
  // their way and how many were just struck, not by how many are in the air.
  private embody(field: PropField, pile: PropPile): void {
    const unit = field.unit;
    const size = CONTACT_RANGE * unit;
    const { where } = this;
    const near = this.solids(size, 1);
    const about = this.solids(size, 2);
    where.clear();
    this.world.solids((center, radius) => {
      // `near` is held by whole cells, so up to one further out
      where.sphere(center.x, center.y, center.z, radius + 2 * size);
    });
    for (const index of [...field.live]) {
      const kind = field.kinds[field.props[index].kind];
      if (kind.air !== 'plate') continue;
      const body = field.bodies[index]!;
      const t = body.translation();
      if (about.occupied(t.x, t.y, t.z)) continue;
      const v = body.linvel();
      if (Math.hypot(v.x, v.y, v.z) > BROADSIDE * unit) continue;
      const at: Vec3 = [t.x, t.y, t.z];
      const ground = this.world.castGround(at, DOWN, 1e4 * unit);
      if (!ground) continue;
      const r = body.rotation();
      pile.loft(
        index,
        at,
        [r.x, r.y, r.z, r.w],
        [v.x, v.y, v.z],
        this.layerOf(kind, field, index),
        ground.point[1],
        unit,
      );
      this.world.leave(field, index);
    }
    if (near.cells === 0) return;
    pile.embody(
      where,
      (x, y, z, index) => field.struck[index] === 0 && near.occupied(x, y, z),
      Physics.const.GRAVITY * unit,
      (index, velocity) => this.enter(field, pile, index, velocity, 0),
    );
  }

  // The cells, `size` wide, within `reach` of them of what a plate can run into: one grid a step
  // for the fields of one unit. Each reach has a grid of its own, for every plate with a body
  // asks whether it is within
  private solids(size: number, reach: number): SpatialGrid {
    const { index } = this.world;
    const name = `solids:${size}:${reach}`;
    if (!index.has(name)) {
      index.define(name, {
        cellSize: size,
        fill: (grid) =>
          this.world.solids((center, radius) =>
            grid.insertSphere(0, center.x, center.y, center.z, radius + reach * size),
          ),
      });
    }
    return index.grid(name);
  }

  // A character stands in the way of the plates flying without bodies as its capsule: one it has
  // come to overlap is put out of it and turned back (PropPile.meetCapsule), but one a blow
  // still carries
  private meet(field: PropField, pile: PropPile, deltaTime: number): void {
    const reach = this.reachOf(field) / 2;
    const gravity = Physics.const.GRAVITY * field.unit;
    const velocity: Vec3 = [0, 0, 0];
    const free = (index: number) => field.struck[index] === 0;
    this.world.capsules((from, to, halfHeight, radius) => {
      for (let k = 0; k < 3; k++) velocity[k] = (to[k] - from[k]) / deltaTime;
      pile.meetCapsule(
        to,
        velocity,
        halfHeight,
        radius + reach,
        LEAF_RESTITUTION,
        gravity,
        field.unit,
        free,
      );
    });
  }

  // The plates of a field in the air collide where there are several together, with bodies of
  // their own or without. Their collisions are taken as a whole, cell by cell, not one by one: a
  // plate moving at u against n others per volume, each a face A across, hits one n·A·u times a
  // second, and a hit of restitution e leaves (1 + e) / 2 less of what two plates move at against
  // each other. So what the plates of a cell move at against their common motion, u, dies as
  // du/dt = -k·u², k = n·A·(1 + e) / 2, which is u / (1 + k·u·dt) after a step. A plate moving
  // away from the middle of its cell's plates hits none of them: that part of its motion it
  // keeps, so what a blow scatters flies apart. The cell's momentum stays what it was. Nothing in
  // this keeps a swarm from closing in on itself, so where a field draws it together it ends
  // PACKED to a plate's length (PropField.packed): there it is a cluster's stuff once it is slow
  // (hold).
  private swarm(field: PropField, pile: PropPile, deltaTime: number): void {
    if (field.plate === 0) return;
    // The flying plates lie in the cells of the pile's grid already; those with bodies are told
    // theirs
    const { flights } = pile;
    const wide = flights.cellSize;
    const fine = SWARM_CELL / wide;
    const side = SWARM_CELL - 1;
    // Per plate in the air: which it is, its cell, which plate's length of it, its mass, where it
    // is and its velocity, which becomes the part of it that meets the others
    const most = field.props.length;
    if (this.swarmPlates.length < most) {
      this.swarmPlates = new Int32Array(most);
      this.swarmCells = new Int32Array(most);
      this.swarmClose = new Uint8Array(most);
      this.swarmMasses = new Float64Array(most);
      this.swarmPlaces = new Float64Array(most * 3);
      this.swarmVelocities = new Float64Array(most * 3);
    }
    const plates = this.swarmPlates;
    const cellOf = this.swarmCells;
    const closeOf = this.swarmClose;
    const masses = this.swarmMasses;
    const places = this.swarmPlaces;
    const velocities = this.swarmVelocities;
    let count = 0;
    // Per cell: its mass, momentum and mass-weighted place (then common velocity and middle), its
    // plates' faces, what they meet each other at (mass-weighted, squared), how many they are,
    // the momentum the step takes from them, and where its counts by the plate's length start
    const CELL = 14;
    let cells = 0;
    for (const index of field.live) {
      if (!this.isPlate(field, index)) continue;
      const t = field.bodies[index]!.translation();
      flights.cellOver(t.x, t.y, t.z);
    }
    // No more cells than hold a flying plate, and one for every plate with a body
    const room = (flights.cells + field.live.size) * CELL;
    if (this.swarmSums.length < room) this.swarmSums = new Float64Array(2 * room);
    const sums = this.swarmSums.fill(0, 0, room);
    if (this.swarmSlots.length < flights.numbers) {
      this.swarmSlots = new Int32Array(flights.numbers);
      this.swarmMarks = new Int32Array(flights.numbers);
    }
    const slots = this.swarmSlots;
    const marks = this.swarmMarks;
    const mark = (this.swarmMark = (this.swarmMark + 1) | 0);
    const { masses: massOf, faces, packed } = field;
    const take = (
      index: number,
      cell: number,
      x: number,
      y: number,
      z: number,
      v: ArrayLike<number>,
      o: number,
    ) => {
      if (marks[cell] !== mark) {
        marks[cell] = mark;
        slots[cell] = cells++ * CELL;
      }
      const slot = slots[cell];
      const mass = massOf[index];
      sums[slot] += mass;
      sums[slot + 1] += mass * v[o];
      sums[slot + 2] += mass * v[o + 1];
      sums[slot + 3] += mass * v[o + 2];
      sums[slot + 4] += mass * x;
      sums[slot + 5] += mass * y;
      sums[slot + 6] += mass * z;
      sums[slot + 7] += faces[index];
      sums[slot + 9]++;
      const a = count * 3;
      plates[count] = index;
      cellOf[count] = slot;
      masses[count] = mass;
      places[a] = x;
      places[a + 1] = y;
      places[a + 2] = z;
      velocities[a] = v[o];
      velocities[a + 1] = v[o + 1];
      velocities[a + 2] = v[o + 2];
      closeOf[count] =
        ((Math.floor(x * fine) & side) * SWARM_CELL + (Math.floor(y * fine) & side)) * SWARM_CELL +
        (Math.floor(z * fine) & side);
      count++;
      packed[index] = 0;
    };
    const p = pile.pose;
    pile.drifting((index, velocity, v) => {
      const s = index * 7;
      take(index, flights.cellOf(index), p[s], p[s + 1], p[s + 2], velocity, v);
    });
    const flying = count;
    const read = [0, 0, 0];
    for (const index of field.live) {
      if (!this.isPlate(field, index)) continue;
      const body = field.bodies[index]!;
      const t = body.translation();
      const v = body.linvel();
      read[0] = v.x;
      read[1] = v.y;
      read[2] = v.z;
      take(index, flights.cellOver(t.x, t.y, t.z), t.x, t.y, t.z, read, 0);
    }
    for (let slot = 0; slot < cells * CELL; slot += CELL) {
      for (let k = 1; k <= 6; k++) sums[slot + k] /= sums[slot];
    }
    for (let n = 0; n < count; n++) {
      const slot = cellOf[n];
      const a = n * 3;
      let away = 0;
      let out = 0;
      for (let k = 0; k < 3; k++) {
        velocities[a + k] -= sums[slot + 1 + k];
        places[a + k] -= sums[slot + 4 + k];
        away += places[a + k] ** 2;
        out += velocities[a + k] * places[a + k];
      }
      // Its way out of the middle of the cell's plates it keeps
      if (out > 0 && away > 0) {
        for (let k = 0; k < 3; k++) velocities[a + k] -= (out / away) * places[a + k];
      }
      sums[slot + 8] +=
        masses[n] * (velocities[a] ** 2 + velocities[a + 1] ** 2 + velocities[a + 2] ** 2);
    }
    const share = (1 + LEAF_RESTITUTION) / 2 / wide ** 3;
    for (let n = 0; n < count; n++) {
      const slot = cellOf[n];
      if (sums[slot + 9] < 2) continue;
      const meeting = Math.sqrt(sums[slot + 8] / sums[slot]);
      const lost = 1 - 1 / (1 + sums[slot + 7] * share * meeting * deltaTime);
      for (let k = 0; k < 3; k++) {
        velocities[n * 3 + k] *= -lost;
        sums[slot + 10 + k] += masses[n] * velocities[n * 3 + k];
      }
    }
    this.pack(field, count, cells, CELL);
    // What each plate's velocity changes by, the cell's momentum kept
    const change = (n: number, k: number) => {
      const slot = cellOf[n];
      return velocities[n * 3 + k] - sums[slot + 10 + k] / sums[slot];
    };
    let n = 0;
    pile.drifting((_, velocity, v) => {
      if (sums[cellOf[n] + 9] >= 2) {
        for (let k = 0; k < 3; k++) velocity[v + k] += change(n, k);
      }
      n++;
    });
    for (n = flying; n < count; n++) {
      const index = plates[n];
      if (sums[cellOf[n] + 9] < 2) continue;
      const body = field.bodies[index]!;
      const v = body.linvel();
      body.setLinvel(
        { x: v.x + change(n, 0), y: v.y + change(n, 1), z: v.z + change(n, 2) },
        false,
      );
    }
  }

  private isPlate(field: PropField, index: number): boolean {
    return field.kinds[field.props[index].kind].air === 'plate';
  }

  // Which of the swarm's first `count` plates lie PACKED to a plate's length: only a cell of the
  // swarm with that many can hold them, and the lengths of it are counted apart
  private pack(field: PropField, count: number, cells: number, CELL: number): void {
    const sums = this.swarmSums;
    const lengths = SWARM_CELL ** 3;
    let crowded = 0;
    for (let slot = 0; slot < cells * CELL; slot += CELL) {
      sums[slot + 13] = sums[slot + 9] >= PACKED ? lengths * crowded++ : -1;
    }
    if (crowded === 0) return;
    if (this.swarmCrowds.length < crowded * lengths) {
      this.swarmCrowds = new Uint8Array(2 * crowded * lengths);
    }
    const crowds = this.swarmCrowds.fill(0, 0, crowded * lengths);
    const { swarmCells: cellOf, swarmClose: closeOf, swarmPlates: plates } = this;
    for (let n = 0; n < count; n++) {
      const start = sums[cellOf[n] + 13];
      // Past PACKED how many more there are makes no difference
      if (start >= 0 && crowds[start + closeOf[n]] < PACKED) crowds[start + closeOf[n]]++;
    }
    for (let n = 0; n < count; n++) {
      const start = sums[cellOf[n] + 13];
      if (start >= 0 && crowds[start + closeOf[n]] >= PACKED) field.packed[plates[n]] = 1;
    }
  }

  // A pile's clusters this frame: each ball made or resized to its volume and read back, taking
  // in the field's bodies and the heaps' props it meets; two that touch become one; one that has
  // lain still long enough, with nothing gathering into it, falls into the heaps. Members on
  // their way to their slots move on, drawn by what holds the ball; members are posed (`posed`)
  // when the ball moved or they did.
  private clump(field: PropField, posed: (index: number) => void, deltaTime: number): void {
    const pile = field.pile!;
    const unit = field.unit;
    // Where each ball was a step ago
    const came = new Map<PropCluster, vec3>();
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
      const mass = this.massOf(cluster);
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
      came.set(cluster, vec3.clone(cluster.position));
      vec3.set(cluster.position, at.x, at.y, at.z);
      quat.set(cluster.rotation, r.x, r.y, r.z, r.w);
      vec3.set(cluster.velocity, v.x, v.y, v.z);
      const ground = this.world.castGround([at.x, at.y, at.z], DOWN, radius + 4 * unit);
      if (ground) cluster.floor = ground.point[1];
      this.land(field, cluster, false);
      pile.take(cluster);
      if (pile.now > cluster.gathering) {
        pile.collapse(cluster, SLUMP * unit, Physics.const.GRAVITY * unit);
        continue;
      }
    }
    // Clusters that touch become one, a pair at a time: the smaller goes into the larger, or
    // either into one that lies over a well (anchor), and it goes on at the velocity the two
    // share. Touching is what it is for a plate on a ball (land): their balls keep each other a
    // contact's width apart
    const touch = this.reachOf(field);
    const join = (one: PropCluster, other: PropCluster) => {
      const kept = other.anchor || (!one.anchor && other.volume > one.volume) ? other : one;
      const gone = kept === one ? other : one;
      const held = this.massOf(kept);
      const brought = this.massOf(gone);
      const v = kept.velocity;
      for (let k = 0; k < 3; k++) {
        // The well has stopped what runs into its cluster: it brings no momentum
        const coming = kept.anchor ? 0 : gone.velocity[k];
        v[k] = (held * v[k] + brought * coming) / (held + brought);
      }
      this.balls.get(kept)?.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
      pile.merge(kept, gone);
    };
    for (;;) {
      const pair = this.touching(field, touch);
      if (!pair) break;
      join(pair[0], pair[1]);
    }
    // A ball whose way over the step went through a well ran into it, however far the step
    // carried it past
    for (const kept of [...pile.clusters]) {
      const well = kept.anchor;
      if (!kept.alive || !well) continue;
      for (const [free, from] of came) {
        if (!free.alive || free.anchor) continue;
        if (segmentDistance(well, from, free.position) < free.radius + touch) join(kept, free);
      }
    }
    // A ball comes to rest to within far less than can be seen before it sleeps: its members are
    // posed again once it is a prop's thickness from where they were drawn
    const still = this.thinnest(field);
    for (const cluster of pile.clusters) {
      const whole = cluster.drift > still;
      pile.seat(
        cluster,
        deltaTime,
        this.pullOn(cluster, unit),
        SLUMP * unit,
        whole ? undefined : posed,
      );
      if (whole) pile.carry(cluster, posed);
    }
  }

  // The first two of a field's clusters that touch, by their centres
  private touching(field: PropField, touch: number): [PropCluster, PropCluster] | undefined {
    const pile = field.pile!;
    const { clusters } = pile;
    if (clusters.length < 2) return undefined;
    return firstTouching(clusters, touch, pile.clustersWithin(touch));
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

  // What comes to rest on a cluster's ball goes into the cluster where it is (lands): the field's
  // plates with bodies that touch it and, `flying`, those flying without, but those a blow still
  // carries (PropWorld.carried), which fly on through. A packed ball stops what
  // runs into it dead, so each brings the ball its momentum, and the ball goes on at the velocity
  // the two share. What lands on the cluster over a well (anchor) the well has stopped: it
  // brings its mass and no momentum.
  private land(field: PropField, cluster: PropCluster, flying: boolean): void {
    const pile = field.pile!;
    const at = cluster.position;
    const reach = this.reachOf(field);
    const within = cluster.radius + reach;
    const still = RESTING * field.unit;
    const momentum = vec3.create();
    let landed = 0;
    const held = cluster.mass;
    const taken = (index: number, velocity: ArrayLike<number>) => {
      const mass = field.masses[index];
      landed += mass;
      if (cluster.anchor) return;
      for (let k = 0; k < 3; k++) momentum[k] += mass * velocity[k];
    };
    const touching = new this.world.rapier.Ball(within);
    for (const body of this.world.propsIn(
      [at[0], at[1], at[2]],
      IDENTITY,
      touching,
      this.reached,
    )) {
      const owner = this.world.propOf(body);
      if (owner?.field !== field) continue;
      const index = owner.index;
      const kind = field.kinds[field.props[index].kind];
      if (kind.air !== 'plate' || field.struck[index] !== 0) continue;
      const bt = body.translation();
      const bv = body.linvel();
      const velocity = [bv.x, bv.y, bv.z];
      if (!lands(cluster, [bt.x, bt.y, bt.z], velocity, within, still)) continue;
      const br = body.rotation();
      taken(index, velocity);
      pile.join(
        cluster,
        index,
        [bt.x, bt.y, bt.z],
        [br.x, br.y, br.z, br.w],
        this.layerOf(kind, field, index),
      );
      this.world.leave(field, index);
    }
    if (flying) {
      pile.catchFlying(
        cluster,
        reach,
        Physics.const.GRAVITY * field.unit,
        still,
        (index) => field.struck[index] === 0,
        taken,
      );
    }
    if (landed === 0) return;
    const v = cluster.velocity;
    for (let k = 0; k < 3; k++) v[k] = (held * v[k] + momentum[k]) / (held + landed);
    this.balls.get(cluster)?.setLinvel({ x: v[0], y: v[1], z: v[2] }, true);
  }

  // The thinnest a field's props are, half through: world units
  private thinnest(field: PropField): number {
    let thinnest = Infinity;
    for (const kind of field.kinds) thinnest = Math.min(thinnest, ...kind.halfExtents);
    return thinnest * field.unit;
  }

  // A cluster's mass: its members'
  private massOf(cluster: PropCluster): number {
    return Math.max(cluster.mass, 1e-6);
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
    if (!kick.jolt) {
      const gravity = Physics.const.GRAVITY * field.unit;
      pile.kickFlying(this.within(region), region, given, ballistic, gravity);
    }
    this.liftColumn(field, pile, region, given, () => true, true, {
      individual: 0,
      ballistic,
    });
  }

  // The force fields on a field that heaps its plates, as the one field they add up to
  // (PropFacts.field): what flies it holds, and where it frees what rests (PropModel.frees) the
  // heaps lift whole (a body force reaches the bottom of a heap as much as its top), to be held
  // from then on. The clusters' balls it holds as it does any body. Where the field brings what it
  // reaches to rest (its wells) the streams it draws in meet and stop one another: a cluster is
  // there — the one its converging sources reach, one started there if there is none — and takes
  // in what lands on its ball (land). What comes to rest elsewhere in the air is a cluster's stuff
  // too (rests). A cluster no converging source reaches breaks up where the field lifts it. The gathering is renewed step by step, so it ends the step the field is no
  // longer there, however it went (its time up, or taken away).
  private hold(
    field: PropField,
    pile: PropPile,
    facts: PropFacts,
    models: PropModels,
    deltaTime: number,
  ): void {
    const sum = facts.field;
    const { sources } = sum;
    const kept = pile.clusters.filter((cluster) => cluster.anchor);
    for (const cluster of kept) cluster.anchor = undefined;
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
    const reach = this.reachOf(field);
    for (const cluster of pile.clusters) {
      if (!cluster.alive) continue;
      // A ball lying on the ground where the fields do not lift it is held by nothing: it is a
      // heap to be, as any ball no field reaches
      const p = cluster.position;
      if (p[1] - cluster.radius <= cluster.floor + reach && !lifts(p)) continue;
      for (const source of sources) {
        if (!Physics.Field.converges(source.law)) continue;
        if (reaches(source.region, cluster.position, cluster.radius)) cluster.pulls.push(source);
      }
      if (cluster.pulls.length > 0) held.push(cluster);
    }
    // A well has the cluster whose ball lies over it, the nearest of them, and one none lies
    // over gets a cluster of its own: what the field has brought to rest there (anchor). The
    // well stops what runs into it: a ball come over it is stopped there, as what lands on its
    // cluster (land) or runs into it (clump) is
    const wells = facts.wells(gravity);
    for (const well of wells) {
      let cluster: PropCluster | undefined;
      let nearest = Infinity;
      for (const candidate of held) {
        if (candidate.anchor) continue;
        if (!well.sources.some((i) => candidate.pulls.includes(sources[i]))) continue;
        const away = vec3.distance(candidate.position, well.at);
        if (away <= candidate.radius + reach && away < nearest) {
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
      cluster.anchor = well.at;
      if (!kept.includes(cluster)) {
        vec3.zero(cluster.velocity);
        this.balls.get(cluster)?.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
    }
    for (const cluster of [...pile.clusters]) {
      if (!cluster.alive || cluster.pulls.length > 0) continue;
      const p = cluster.position;
      if (!sources.some((source) => reaches(source.region, p, cluster.radius))) continue;
      if (!lifts(p)) continue;
      pile.strip(cluster, () => true, still, { individual: 0 }, unit);
    }
    for (const source of sources) {
      this.liftColumn(field, pile, source.region, still, lifts, false, {
        individual: 0,
      });
    }
    // What has come to rest in the air is the stuff of a cluster — a plate the fields hold there
    // against gravity, or one of those a field has drawn together until they lie `packed` and
    // hold one another (`propped`: it would be moving by now if nothing stood in its way; plates
    // lifted off a heap lie packed too, and are slow only because they have just started): it
    // goes into the cluster whose ball it lies against, or is the first of one there
    const balanced = BALANCED * gravity;
    const rests = (position: Vec3, pulled: Float32Array, index: number, propped: boolean) => {
      const pressed = propped && field.packed[index] === 1;
      if (!pressed && Math.hypot(pulled[0], pulled[1] - gravity, pulled[2]) > balanced) {
        return undefined;
      }
      for (const cluster of held) {
        if (vec3.distance(cluster.position, position) <= cluster.radius + reach) return cluster;
      }
      const pulls = sources.filter(
        (source, i) =>
          Physics.Field.converges(source.law) && Physics.Field.reaches(sum, i, position),
      );
      if (pulls.length === 0) return undefined;
      let low = Infinity;
      for (const bounds of sum.bounds) low = Math.min(low, bounds[0][1]);
      const floor =
        this.world.castGround(position, DOWN, position[1] - low + 4 * unit)?.point[1] ?? low;
      const cluster = pile.gather(position, floor, 0);
      cluster.pulls.push(...pulls);
      held.push(cluster);
      return cluster;
    };
    // What a blow carries slows, or is let go, wherever it flies, within the fields or not
    for (const index of field.thrown) {
      if (pile.flies(index)) this.world.carried(field, index, pile.speedOf(index, gravity));
    }
    pile.holdFlying(
      facts.held,
      (batch) => {
        this.fields.sample(sum, batch);
        for (let n = 0; n < batch.count; n++) {
          if (field.struck[batch.index[n]] === 0) continue;
          batch.gained.fill(0, n * 3, n * 3 + 3);
          batch.rate[n] = 0;
        }
      },
      deltaTime,
      gravity,
      RESTING * unit,
      rests,
    );
    // The same of the plates with bodies
    const slow = RESTING * unit;
    for (const index of field.live) {
      const kind = field.kinds[field.props[index].kind];
      if (kind.air !== 'plate') continue;
      const body = field.bodies[index]!;
      const v = body.linvel();
      if (Math.hypot(v.x, v.y, v.z) >= slow) continue;
      const t = body.translation();
      const at: Vec3 = [t.x, t.y, t.z];
      Physics.Field.sample(gained, 0, sum, at);
      // A body is slow where it lies on something, which is no rest in the air: only balance is
      const cluster = rests(at, gained, index, false);
      if (!cluster) continue;
      const r = body.rotation();
      pile.join(cluster, index, at, [r.x, r.y, r.z, r.w], this.layerOf(kind, field, index));
      this.world.leave(field, index);
    }
    for (const cluster of held) {
      cluster.gathering = Math.max(cluster.gathering, pile.now + deltaTime);
      this.land(field, cluster, true);
    }
  }

  // The force fields move the clusters' balls as they do any body (PropBodies.hold): by a force
  // until the next step, their motion dying away over `deltaTime`; a ball asleep stays so until
  // the field where it lies is another
  private holdBalls(pile: PropPile, facts: PropFacts, deltaTime: number): void {
    const gained = this.gained;
    const lead = this.world.lead(deltaTime);
    for (const cluster of pile.clusters) {
      const ball = this.balls.get(cluster);
      if (!ball) continue;
      ball.resetForces(false);
      const at = ball.translation();
      let rate = Physics.Field.sample(gained, 0, facts.field, [at.x, at.y, at.z]);
      const last = cluster.held;
      if (ball.isSleeping()) {
        if (gained[0] === last[0] && gained[1] === last[1] && gained[2] === last[2]) continue;
        ball.wakeUp();
      }
      vec3.copy(last, gained);
      const moving = ball.linvel();
      if (lead > 0 && (moving.x !== 0 || moving.y !== 0 || moving.z !== 0)) {
        rate = Physics.Field.sample(gained, 0, facts.field, [
          at.x + moving.x * lead,
          at.y + moving.y * lead,
          at.z + moving.z * lead,
        ]);
      }
      vec3.copy(cluster.forced, gained);
      const mass = ball.mass();
      ball.addForce({ x: gained[0] * mass, y: gained[1] * mass, z: gained[2] * mass }, false);
      if (rate === 0) continue;
      const damped = Math.exp(-rate * deltaTime);
      const v = ball.linvel();
      ball.setLinvel({ x: v.x * damped, y: v.y * damped, z: v.z * damped }, false);
    }
  }

  /**
   * The force fields' forces on the balls, worked out again where the balls have come to
   * between two steps of one call (PropWorld.step): each ball's is changed by what the field
   * differs by there from where it was last asked. `lead`: PropWorld.lead.
   */
  holdOn(facts: PropFacts, lead: number): void {
    if (facts.field.sources.length === 0) return;
    const gained = this.gained;
    for (const [cluster, ball] of this.balls) {
      if (ball.isSleeping()) continue;
      const at = ball.translation();
      const moving = ball.linvel();
      Physics.Field.sample(gained, 0, facts.field, [
        at.x + moving.x * lead,
        at.y + moving.y * lead,
        at.z + moving.z * lead,
      ]);
      const last = cluster.forced;
      const mass = ball.mass();
      ball.addForce(
        {
          x: (gained[0] - last[0]) * mass,
          y: (gained[1] - last[1]) * mass,
          z: (gained[2] - last[2]) * mass,
        },
        false,
      );
      vec3.copy(last, gained);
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
    pile.lift(
      this.within(region),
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

  // The scope of a region
  private within(region: Physics.Volume.Shape): Scope {
    const [low, high] = Physics.Volume.bounds(region);
    return this.where.clear().box(low[0], low[1], low[2], high[0], high[1], high[2]);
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
      const mass = field.masses[index];
      models.at(position).strike(out, offset, sweep, position, mass, field.unit);
      field.strike(index);
    };
    const struck = (out: Float32Array, offset: number, position: Vec3, index: number) => {
      out.fill(0, offset, offset + 3);
      flying(out, offset, position, index);
      pile.hit(index);
    };
    // What a blade throws out of a ball flies through open air, where the blow and the air are
    // all that move it: it needs no body. What it throws off a heap skims the ground it lay on,
    // which a body answers
    for (const cluster of [...pile.clusters]) {
      if (vec3.distance(cluster.position, center) >= cluster.radius + bound + radius) continue;
      const blown =
        models.at(cluster.position).level === 'simulated' &&
        this.blow(field, pile, cluster, sweep, reach);
      if (!blown) pile.strip(cluster, inside, struck, { individual: 0 }, field.unit);
    }
    const where = this.where.clear().sphere(center[0], center[1], center[2], bound + radius);
    pile.lift(
      where,
      (_, below) => {
        let deepest = -1;
        for (let k = 0, p = below(0); p; p = below(++k)) {
          if (inside(p)) deepest = k;
        }
        return deepest + 1;
      },
      struck,
      { individual: Infinity },
      field.unit,
    );
    pile.strikeFlying(where, inside, flying, field.unit);
  }

  // A blade's blow on a cluster, whose members lie packed against one another: what the blade
  // meets cannot give way but by driving what lies behind it, so the blow goes on through the
  // ball in a wedge that opens ahead of the blade as wide as packed grains pass a load on (SPREAD).
  // The blade and all it drives go on as one (an inelastic blow: leaves do not bounce), each
  // driven member away from the blade, so they leave as a jet that fans out. That puts the
  // energy of the driven into the ball, which holds together by what draws its members in
  // (pullOn): where the blow's energy is more than it takes to bring every member out to the
  // ball's surface against that, m·a·R / 5 for a ball drawn evenly, the ball does not hold, and
  // the rest flies apart from the line of the blow with what energy is over. Where it is less,
  // the ball loses the jet and stays. A blow too slow for that either — the driven have less
  // energy than it takes to bring them out — drives nothing out: false, and the blade moves
  // only what it meets.
  private blow(
    field: PropField,
    pile: PropPile,
    cluster: PropCluster,
    sweep: PropSweep,
    reach: number,
  ): boolean {
    const center = vec3.clone(cluster.position);
    const target = this.target;
    const velocity = this.velocity;
    const along = this.along;
    const massOf = (index: number) => field.masses[index];
    // Where a member lies from the blade: how far ahead of it the way the blade goes (across
    // its length: what goes along it slides), and how far off to the side. Into `way`, the
    // direction from the blade to it; whether the blow drives it
    const way = this.way;
    const normal = this.normal;
    const point = vec3.create();
    const driven = (position: Vec3): boolean => {
      sweep.bladeAt(vec3.copy(point, position), target, velocity, along);
      vec3.scaleAndAdd(normal, velocity, along, -vec3.dot(velocity, along));
      const speed = vec3.length(normal);
      if (!(speed > 0)) return false;
      vec3.scale(normal, normal, 1 / speed);
      vec3.subtract(way, position, target);
      const ahead = vec3.dot(way, normal);
      const aside = Math.sqrt(Math.max(0, vec3.squaredLength(way) - ahead * ahead));
      if (ahead < -(sweep.radius + reach)) return false;
      if (aside > sweep.radius + reach + Math.max(0, ahead) * SPREAD) return false;
      // What the blade has in it goes the blade's way
      vec3.scaleAndAdd(way, way, normal, Math.max(0, sweep.radius + reach - ahead));
      vec3.normalize(way, way);
      return true;
    };
    // Which members the blow drives and which way, by their place among the members: worked out
    // once a member
    const count = cluster.members.length;
    if (this.drove.length < count) {
      this.drove = new Uint8Array(2 * count);
      this.ways = new Float32Array(6 * count);
    }
    const drove = this.drove;
    const ways = this.ways;
    let drivenMass = 0;
    let mass = 0;
    pile.visit(cluster, (position, index, k) => {
      const m = massOf(index);
      mass += m;
      drove[k] = driven(position) ? 1 : 0;
      if (!drove[k]) return;
      drivenMass += m;
      ways[k * 3] = way[0];
      ways[k * 3 + 1] = way[1];
      ways[k * 3 + 2] = way[2];
    });
    if (!(drivenMass > 0)) return false;
    // The blade's speed across itself where it comes nearest the ball's middle
    sweep.bladeAt(vec3.copy(point, center), target, velocity, along);
    vec3.scaleAndAdd(normal, velocity, along, -vec3.dot(velocity, along));
    const struck = vec3.length(normal);
    const shared = (sweep.mass * struck) / (sweep.mass + drivenMass);
    const energy = 0.5 * drivenMass * shared * shared;
    const binding = (mass * this.pullOn(cluster, field.unit) * cluster.radius) / 5;
    if (energy * mass <= binding * drivenMass) return false;
    const apart = energy > binding ? Math.sqrt((2 * (energy - binding)) / mass) : 0;
    const axis = vec3.scale(vec3.create(), normal, 1 / (struck || 1));
    const from = vec3.clone(target);
    pile.strip(
      cluster,
      (_, __, k) => apart > 0 || drove[k] === 1,
      (out, offset, position, index, k) => {
        if (drove[k]) {
          // Each as fast across the blade as the blade there goes, shared likewise
          out[offset] = ways[k * 3] * shared;
          out[offset + 1] = ways[k * 3 + 1] * shared;
          out[offset + 2] = ways[k * 3 + 2] * shared;
        } else {
          vec3.subtract(way, position, from);
          vec3.scaleAndAdd(way, way, axis, -vec3.dot(way, axis));
          if (vec3.length(way) > 0) vec3.normalize(way, way);
          else vec3.copy(way, axis);
          out[offset] = way[0] * apart;
          out[offset + 1] = way[1] * apart;
          out[offset + 2] = way[2] * apart;
        }
        field.strike(index);
        pile.hit(index);
      },
      { individual: 0 },
      field.unit,
    );
    return true;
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
    const kindOf = (index: number) => field.made[index];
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
        { individual: 0 },
        unit,
      );
    }
    // Only the heaps under air that may be that fast are looked at: the rest lie still
    models.stirs(lifting, this.where.clear());
    pile.lift(
      this.where,
      (top, below, propAt) =>
        models.at(top).air.mayReach(lifting, top)
          ? peeled((k) => {
              const position = k === 0 ? top : below(k);
              return position && peelOf(propAt(k), position).time;
            })
          : 0,
      leaves,
      { individual: 0 },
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
    const shoved = (out: Float32Array, offset: number, position: Vec3, index: number) => {
      out.fill(0, offset, offset + 3);
      models.at(position).shove(out, offset, wake, position, unit);
      field.strike(index);
    };
    // As a blade's cut: what is knocked out of a ball needs no body, what is knocked off a heap
    // skims the ground
    for (const cluster of [...pile.clusters]) {
      if (vec3.distance(cluster.position, center) >= cluster.radius + radius) continue;
      pile.strip(cluster, moved, shoved, { individual: 0 }, unit);
    }
    pile.lift(
      this.where.clear().sphere(center[0], center[1], center[2], radius),
      (_, below) => {
        let deepest = -1;
        for (let k = 0, p = below(0); p; p = below(++k)) {
          if (moved(p)) deepest = k;
        }
        return deepest + 1;
      },
      shoved,
      { individual: Infinity },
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
/**
 * The first pair of balls, in the order of `clusters`, whose surfaces are less than `touch`
 * apart: the pair one finds going through every pair in turn, found through `grid`, which holds
 * each as its place in `clusters`, its cells at least touchCell wide.
 */
export function firstTouching<T extends { position: ReadonlyVec3; radius: number }>(
  clusters: readonly T[],
  touch: number,
  grid: SpatialGrid,
): [T, T] | undefined {
  const n = clusters.length;
  if (n < 2) return undefined;
  let first = Infinity;
  grid.pairs((a, b) => {
    const key = a < b ? a * n + b : b * n + a;
    if (key >= first) return;
    const one = clusters[a];
    const other = clusters[b];
    if (vec3.distance(one.position, other.position) < one.radius + other.radius + touch) {
      first = key;
    }
  });
  if (first === Infinity) return undefined;
  return [clusters[Math.floor(first / n)], clusters[first % n]];
}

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
