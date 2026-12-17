import { LEAF_RESTITUTION } from '../models/models';
import type { PropField } from '../simulation/PropWorld';
import type { Flight } from './Flight';
import type { PropModule, PropStep } from './PropModule';
import type { PropRows } from './PropRows';

// Prop lengths: the cell over which a crowd in the air is taken to be evenly spread and to drift
// as one, and which the flying props are kept by. A power of two: a prop's length of a cell is
// told by the low bits of its number
export const CROWD_CELL = 4;
// How many props within a prop's length of space lie on one another
const PACKED = 4;

/**
 * The props of a field in the air collide where there are several together, with bodies of their
 * own or without. Their collisions are taken as a whole, cell by cell, not one by one: a plate
 * moving at u against n others per volume, each a face A across, hits one n·A·u times a second,
 * and a hit of restitution e leaves (1 + e) / 2 less of what two plates move at against each
 * other. So what the plates of a cell move at against their common motion, u, dies as
 * du/dt = -k·u², k = n·A·(1 + e) / 2, which is u / (1 + k·u·dt) after a step. A plate moving away
 * from the middle of its cell's plates hits none of them: that part of its motion it keeps, so
 * what a blow scatters flies apart. The cell's momentum stays what it was. Nothing in this keeps a
 * crowd from closing in on itself, so where a field draws it together it ends PACKED to a plate's
 * length (PropField.packed): there it is a cluster's stuff once it is slow (GatherRole).
 */
export class Crowd implements PropModule {
  // The plates in the air and their cells, a step's worth, kept for the next to fill
  private members = new Int32Array(0);
  private cells = new Int32Array(0);
  private close = new Uint8Array(0);
  // Per cell of the flying props' grid: which of the crowd's cells it is, in the crowd marked
  private slots = new Int32Array(0);
  private marks = new Int32Array(0);
  private mark = 0;
  private crowds = new Uint8Array(0);
  private masses = new Float64Array(0);
  private places = new Float64Array(0);
  private velocities = new Float64Array(0);
  private sums = new Float64Array(0);

  constructor(
    private readonly rows: PropRows,
    private readonly flight: Flight,
  ) {}

  gather({ field, dt }: PropStep): void {
    // The flying props lie in the cells of their grid already; those with bodies are told theirs
    const { grid: flights } = this.flight;
    const wide = flights.cellSize;
    const fine = CROWD_CELL / wide;
    const side = CROWD_CELL - 1;
    // Per plate in the air: which it is, its cell, which plate's length of it, its mass, where it
    // is and its velocity, which becomes the part of it that meets the others
    const most = field.props.length;
    if (this.members.length < most) {
      this.members = new Int32Array(most);
      this.cells = new Int32Array(most);
      this.close = new Uint8Array(most);
      this.masses = new Float64Array(most);
      this.places = new Float64Array(most * 3);
      this.velocities = new Float64Array(most * 3);
    }
    const plates = this.members;
    const cellOf = this.cells;
    const closeOf = this.close;
    const masses = this.masses;
    const places = this.places;
    const velocities = this.velocities;
    let count = 0;
    // Per cell: its mass, momentum and mass-weighted place (then common velocity and middle), its
    // plates' faces, what they meet each other at (mass-weighted, squared), how many they are,
    // the momentum the step takes from them, and where its counts by the plate's length start
    const CELL = 14;
    let cells = 0;
    for (const index of field.live) {
      const t = field.bodies[index]!.translation();
      flights.cellOver(t.x, t.y, t.z);
    }
    // No more cells than hold a flying plate, and one for every plate with a body
    const room = (flights.cells + field.live.size) * CELL;
    if (this.sums.length < room) this.sums = new Float64Array(2 * room);
    const sums = this.sums.fill(0, 0, room);
    if (this.slots.length < flights.numbers) {
      this.slots = new Int32Array(flights.numbers);
      this.marks = new Int32Array(flights.numbers);
    }
    const slots = this.slots;
    const marks = this.marks;
    const mark = (this.mark = (this.mark + 1) | 0);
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
        ((Math.floor(x * fine) & side) * CROWD_CELL + (Math.floor(y * fine) & side)) * CROWD_CELL +
        (Math.floor(z * fine) & side);
      count++;
      packed[index] = 0;
    };
    const p = this.rows.pose;
    this.flight.drifting((index, velocity, v) => {
      const s = index * 7;
      take(index, flights.cellOf(index), p[s], p[s + 1], p[s + 2], velocity, v);
    });
    const flying = count;
    const read = [0, 0, 0];
    for (const index of field.live) {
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
      const lost = 1 - 1 / (1 + sums[slot + 7] * share * meeting * dt);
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
    this.flight.drifting((_, velocity, v) => {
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

  // Which of the crowd's first `count` plates lie PACKED to a plate's length: only a cell of the
  // crowd with that many can hold them, and the lengths of it are counted apart
  private pack(field: PropField, count: number, cells: number, CELL: number): void {
    const sums = this.sums;
    const lengths = CROWD_CELL ** 3;
    let crowded = 0;
    for (let slot = 0; slot < cells * CELL; slot += CELL) {
      sums[slot + 13] = sums[slot + 9] >= PACKED ? lengths * crowded++ : -1;
    }
    if (crowded === 0) return;
    if (this.crowds.length < crowded * lengths) {
      this.crowds = new Uint8Array(2 * crowded * lengths);
    }
    const crowds = this.crowds.fill(0, 0, crowded * lengths);
    const { cells: cellOf, close: closeOf, members: plates } = this;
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
}
