import { KernelCall } from '@kernels/kernel';
import { boxPlane } from '@kernels/library';
import type { KernelModule } from '@kernels/module';
import { Table } from '@kernels/table';
import { Physics } from '@physics';

/** Floats of a surface: its unit normal and how far along it the surface lies; all 0 for none. */
export const PLANE = 4;

// A contact as the kernel reads it
const CONTACT_ROWS = {
  normal: 3,
  distance: 1,
  half: 3,
  rotation: 4,
  velocity: 3,
  spin: 3,
  out: 1,
} as const;

/**
 * Many boxes each against a surface of its own (Physics.Contact.boxOnPlane at each): those near
 * enough to theirs to touch it are the rows, so a box in the air costs a distance.
 */
export class BoxContacts {
  private readonly solve: KernelCall<typeof boxPlane.layout>;
  private rows: Table<typeof CONTACT_ROWS>;
  // By row: which box it is
  private boxOf = new Int32Array(0);

  constructor(private readonly kernels: KernelModule) {
    this.solve = new KernelCall(kernels, boxPlane).set({
      held: Physics.Contact.BOX_HELD,
      passes: Physics.Contact.BOX_PASSES,
    });
    this.rows = this.rowsFor(1);
  }

  /**
   * The first `count` of `boxes` against the surfaces of `planes` (PLANE floats a box), moved and
   * turned by what holds them there; `touched` is set at each that touches.
   */
  meet(
    boxes: Physics.Contact.BoxBodies,
    planes: Float32Array,
    count: number,
    contact: Physics.Contact.BoxContact,
    touched: Uint8Array,
  ): void {
    const { position, velocity, rotation, spin, half } = boxes;
    if (this.rows.capacity < count) {
      this.rows.release();
      this.rows = this.rowsFor(count);
    }
    if (this.boxOf.length < count) this.boxOf = new Int32Array(this.rows.capacity);
    const { rows, boxOf } = this;
    const vector = (column: 'normal' | 'half' | 'velocity' | 'spin') =>
      [rows.plane(column, 0), rows.plane(column, 1), rows.plane(column, 2)] as const;
    const [nx, ny, nz] = vector('normal');
    const [hx, hy, hz] = vector('half');
    const [vx, vy, vz] = vector('velocity');
    const [sx, sy, sz] = vector('spin');
    const turned = [0, 1, 2, 3].map((k) => rows.plane('rotation', k));
    const distances = rows.plane('distance');
    let row = 0;
    for (let i = 0; i < count; i++) {
      const p = PLANE * i;
      const x = planes[p];
      const y = planes[p + 1];
      const z = planes[p + 2];
      if (x === 0 && y === 0 && z === 0) continue;
      const a = 3 * i;
      const distance = position[a] * x + position[a + 1] * y + position[a + 2] * z - planes[p + 3];
      const hi = half[a];
      const hj = half[a + 1];
      const hk = half[a + 2];
      if (distance > 0 && distance * distance >= hi * hi + hj * hj + hk * hk) continue;
      nx[row] = x;
      ny[row] = y;
      nz[row] = z;
      distances[row] = distance;
      hx[row] = hi;
      hy[row] = hj;
      hz[row] = hk;
      for (let k = 0; k < 4; k++) turned[k][row] = rotation[4 * i + k];
      vx[row] = velocity[a];
      vy[row] = velocity[a + 1];
      vz[row] = velocity[a + 2];
      sx[row] = spin[a];
      sy[row] = spin[a + 1];
      sz[row] = spin[a + 2];
      boxOf[row++] = i;
    }
    if (row === 0) return;
    rows.count = row;
    this.solve.set({ ...contact }).run(0, rows.rows);
    const out = rows.plane('out');
    for (let r = 0; r < row; r++) {
      if (!(out[r] > 0)) continue;
      const i = boxOf[r];
      const a = 3 * i;
      touched[i] = 1;
      position[a] += nx[r] * out[r];
      position[a + 1] += ny[r] * out[r];
      position[a + 2] += nz[r] * out[r];
      velocity[a] = vx[r];
      velocity[a + 1] = vy[r];
      velocity[a + 2] = vz[r];
      spin[a] = sx[r];
      spin[a + 1] = sy[r];
      spin[a + 2] = sz[r];
    }
  }

  private rowsFor(count: number): Table<typeof CONTACT_ROWS> {
    const rows = new Table(this.kernels, CONTACT_ROWS, count);
    this.solve.set({
      normal: rows.addresses('normal'),
      distance: rows.address('distance'),
      half: rows.addresses('half'),
      rotation: rows.addresses('rotation'),
      velocity: rows.addresses('velocity'),
      spin: rows.addresses('spin'),
      out: rows.address('out'),
    });
    return rows;
  }
}
