import { KernelCall } from '@kernels/kernel';
import { FIELD_LAW, FIELD_SHAPE, fieldSource } from '@kernels/library';
import type { KernelModule } from '@kernels/module';
import { Table } from '@kernels/table';
import { Physics } from '@physics';
import type { Vec3 } from '../../../../types/types';

// A batch as the field kernel reads it
const FIELD_ROWS = { point: 3, gained: 3, rate: 1 } as const;

/**
 * The flying props force fields may reach, a prop a slot: which each is and where (three numbers
 * a slot), and what the fields give it there: the acceleration it gains (`gained`, three numbers
 * a slot, world units a second²) and the rate its motion dies away at (`rate`, per second).
 */
export interface HeldBatch {
  count: number;
  index: Int32Array;
  position: Float64Array;
  gained: Float32Array;
  rate: Float32Array;
}

/**
 * A field of a space sampled at many points at once (Physics.Field.sample at each): the points
 * as rows, a source of the field a kernel call over them. A source whose region is a compound
 * of solids the kernel does not know is added a point at a time.
 */
export class FieldRows {
  // The rows' points are measured from the batch's first, which keeps in an f32 the precision
  // a region's edge needs wherever in the world the batch lies
  private readonly source: KernelCall<typeof fieldSource.layout>;
  private rows: Table<typeof FIELD_ROWS>;
  private readonly point: Vec3 = [0, 0, 0];
  private readonly one: Vec3 = [0, 0, 0];

  constructor(private readonly kernels: KernelModule) {
    this.source = new KernelCall(kernels, fieldSource);
    this.rows = this.rowsFor(1);
  }

  /** What `field` gives at each of the batch's positions, into its `gained` and `rate`. */
  sample(field: Physics.Field.Sum, batch: HeldBatch): void {
    const { count, position, gained, rate } = batch;
    if (count === 0) return;
    if (this.rows.capacity < count) {
      this.rows.release();
      this.rows = this.rowsFor(count);
    }
    const rows = this.rows;
    rows.count = count;
    const ox = position[0];
    const oy = position[1];
    const oz = position[2];
    const px = rows.plane('point', 0);
    const py = rows.plane('point', 1);
    const pz = rows.plane('point', 2);
    for (let row = 0; row < count; row++) {
      const s = row * 3;
      px[row] = position[s] - ox;
      py[row] = position[s + 1] - oy;
      pz[row] = position[s + 2] - oz;
    }
    const gx = rows.plane('gained', 0).fill(0, 0, rows.rows);
    const gy = rows.plane('gained', 1).fill(0, 0, rows.rows);
    const gz = rows.plane('gained', 2).fill(0, 0, rows.rows);
    const rates = rows.plane('rate').fill(0, 0, rows.rows);
    const from = (p: ArrayLike<number>): Vec3 => [p[0] - ox, p[1] - oy, p[2] - oz];
    let compounds = false;
    field.sources.forEach(({ region, law, at, damping }, i) => {
      const call = this.source;
      switch (region.kind) {
        case 'sphere':
          call.set({ shape: FIELD_SHAPE.sphere, a: from(region.center), radius: region.radius });
          break;
        case 'cylinder':
          call.set({
            shape: FIELD_SHAPE.cylinder,
            a: from(region.base),
            b: [0, region.height, 0],
            radius: region.radius,
          });
          break;
        case 'capsule':
          call.set({
            shape: FIELD_SHAPE.capsule,
            a: from(region.from),
            b: from(region.to),
            radius: region.radius,
          });
          break;
        case 'box':
          call.set({
            shape: FIELD_SHAPE.box,
            a: from(region.center),
            b: [region.size[0] / 2, region.size[1] / 2, region.size[2] / 2],
          });
          break;
        case 'compound':
          compounds = true;
          return;
      }
      const [low, high] = field.bounds[i];
      call.set({ low: from(low), high: from(high), damping });
      if (law.kind === 'uniform') call.set({ law: FIELD_LAW.uniform, at: law.acceleration });
      else {
        call.set({
          law: law.falloff === 'inverseSquare' ? FIELD_LAW.inverseSquare : FIELD_LAW.constant,
          at: from(at),
          strength: law.strength,
          core: law.core,
        });
      }
      call.run(0, rows.rows);
    });
    for (let row = 0; row < count; row++) {
      const s = row * 3;
      gained[s] = gx[row];
      gained[s + 1] = gy[row];
      gained[s + 2] = gz[row];
    }
    rate.set(rates.subarray(0, count));
    if (!compounds) return;
    const { point, one } = this;
    field.sources.forEach((source, i) => {
      if (source.region.kind !== 'compound') return;
      for (let row = 0; row < count; row++) {
        const s = row * 3;
        point[0] = position[s];
        point[1] = position[s + 1];
        point[2] = position[s + 2];
        if (!Physics.Field.reaches(field, i, point)) continue;
        Physics.Field.accelerationAt(one, 0, source.law, source.at, point);
        gained[s] += one[0];
        gained[s + 1] += one[1];
        gained[s + 2] += one[2];
        rate[row] += source.damping;
      }
    });
  }

  private rowsFor(count: number): Table<typeof FIELD_ROWS> {
    const rows = new Table(this.kernels, FIELD_ROWS, count);
    this.source.set({
      point: rows.addresses('point'),
      gained: rows.addresses('gained'),
      rate: rows.address('rate'),
    });
    return rows;
  }
}
