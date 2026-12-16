/**
 * Boxes as rigid bodies, structure of arrays, in any one unit of length: three numbers a box for
 * its center, its velocity, its spin (radians a second, about the world's axes) and its half
 * extents, four for its rotation (a unit quaternion x, y, z, w). Their mass, evenly spread,
 * cancels out of a contact with something that does not move.
 */
export interface BoxBodies {
  position: Float64Array;
  velocity: Float32Array;
  rotation: Float32Array;
  spin: Float32Array;
  half: Float32Array;
}

export interface BoxContact {
  // Of the closing speed, what a corner keeps on its way out, when it came in faster than `soft`
  restitution: number;
  soft: number;
  friction: number;
}

/** Times the corners are gone over: what stops one sets another moving. */
export const BOX_PASSES = 4;
/**
 * A corner this close over the plane, in the box's reach toward it, is held with those in it: a
 * box lying on a face a hair off level rests on all four of its corners, not on one after another.
 */
export const BOX_HELD = 0.02;

const CORNERS = 8;
// The box's axes, its inverse inertia a unit of mass, and the plane's normal and two directions
// across it
const axes = new Float64Array(9);
const inertia = new Float64Array(9);
const directions = new Float64Array(9);
// Of each corner held: for each direction the arm's moment about the middle and the spin a unit
// impulse there gives (3 and 3), what it yields to that impulse, and the impulse so far
const ROW = 8;
const rows = new Float64Array(CORNERS * 3 * ROW);
// How fast each corner held is to leave
const leaving = new Float64Array(CORNERS);

/**
 * Box `i` against the solid below the plane `nx·x + ny·y + nz·z = d` of unit normal. The corners
 * in the solid hold it with impulses that push and never pull, and Coulomb friction across the
 * plane (projected Gauss-Seidel: the corners are gone over several times, each adding to or
 * taking back from its own impulse, so what one gave too much comes off again and a box on its
 * face is left lying, not rocking). Then the box is put back out. Returns whether they touch.
 */
export function boxOnPlane(
  { position, velocity, rotation, spin, half }: BoxBodies,
  i: number,
  nx: number,
  ny: number,
  nz: number,
  d: number,
  { restitution, soft, friction }: BoxContact,
): boolean {
  const a = 3 * i;
  const distance = position[a] * nx + position[a + 1] * ny + position[a + 2] * nz - d;
  const hx = half[a];
  const hy = half[a + 1];
  const hz = half[a + 2];
  if (distance > 0 && distance * distance >= hx * hx + hy * hy + hz * hz) return false;

  const q = 4 * i;
  const x = rotation[q];
  const y = rotation[q + 1];
  const z = rotation[q + 2];
  const w = rotation[q + 3];
  axes[0] = 1 - 2 * (y * y + z * z);
  axes[1] = 2 * (x * y + w * z);
  axes[2] = 2 * (x * z - w * y);
  axes[3] = 2 * (x * y - w * z);
  axes[4] = 1 - 2 * (x * x + z * z);
  axes[5] = 2 * (y * z + w * x);
  axes[6] = 2 * (x * z + w * y);
  axes[7] = 2 * (y * z - w * x);
  axes[8] = 1 - 2 * (x * x + y * y);
  // How far along the normal each half extent reaches
  const ex = hx * (axes[0] * nx + axes[1] * ny + axes[2] * nz);
  const ey = hy * (axes[3] * nx + axes[4] * ny + axes[5] * nz);
  const ez = hz * (axes[6] * nx + axes[7] * ny + axes[8] * nz);
  const reach = Math.abs(ex) + Math.abs(ey) + Math.abs(ez);
  if (distance >= reach) return false;

  const ix = 3 / (hy * hy + hz * hz);
  const iy = 3 / (hx * hx + hz * hz);
  const iz = 3 / (hx * hx + hy * hy);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      inertia[3 * r + c] =
        ix * axes[r] * axes[c] + iy * axes[3 + r] * axes[3 + c] + iz * axes[6 + r] * axes[6 + c];
    }
  }
  setDirections(nx, ny, nz);

  let vx = velocity[a];
  let vy = velocity[a + 1];
  let vz = velocity[a + 2];
  let sx = spin[a];
  let sy = spin[a + 1];
  let sz = spin[a + 2];
  let held = 0;
  for (let corner = 0; corner < CORNERS; corner++) {
    const cx = corner & 1 ? 1 : -1;
    const cy = corner & 2 ? 1 : -1;
    const cz = corner & 4 ? 1 : -1;
    if (distance + cx * ex + cy * ey + cz * ez >= BOX_HELD * reach) continue;
    const rx = cx * hx * axes[0] + cy * hy * axes[3] + cz * hz * axes[6];
    const ry = cx * hx * axes[1] + cy * hy * axes[4] + cz * hz * axes[7];
    const rz = cx * hx * axes[2] + cy * hy * axes[5] + cz * hz * axes[8];
    for (let k = 0; k < 3; k++) {
      const at = ROW * (3 * held + k);
      const dx = directions[3 * k];
      const dy = directions[3 * k + 1];
      const dz = directions[3 * k + 2];
      const mx = ry * dz - rz * dy;
      const my = rz * dx - rx * dz;
      const mz = rx * dy - ry * dx;
      const tx = inertia[0] * mx + inertia[1] * my + inertia[2] * mz;
      const ty = inertia[3] * mx + inertia[4] * my + inertia[5] * mz;
      const tz = inertia[6] * mx + inertia[7] * my + inertia[8] * mz;
      rows[at] = mx;
      rows[at + 1] = my;
      rows[at + 2] = mz;
      rows[at + 3] = tx;
      rows[at + 4] = ty;
      rows[at + 5] = tz;
      rows[at + 6] = 1 / (1 + mx * tx + my * ty + mz * tz);
      rows[at + 7] = 0;
    }
    const n = ROW * 3 * held;
    const closing = -(
      vx * nx +
      vy * ny +
      vz * nz +
      sx * rows[n] +
      sy * rows[n + 1] +
      sz * rows[n + 2]
    );
    leaving[held] = closing > soft ? restitution * closing : 0;
    held++;
  }

  // What the direction's row at `at` changes the motion by, given `by` more of its impulse
  const push = (at: number, k: number, by: number) => {
    vx += directions[3 * k] * by;
    vy += directions[3 * k + 1] * by;
    vz += directions[3 * k + 2] * by;
    sx += rows[at + 3] * by;
    sy += rows[at + 4] * by;
    sz += rows[at + 5] * by;
  };
  // How fast the corner of the row at `at` moves along its direction
  const along = (at: number, k: number) =>
    vx * directions[3 * k] +
    vy * directions[3 * k + 1] +
    vz * directions[3 * k + 2] +
    sx * rows[at] +
    sy * rows[at + 1] +
    sz * rows[at + 2];

  for (let pass = 0; pass < BOX_PASSES; pass++) {
    for (let corner = 0; corner < held; corner++) {
      const n = ROW * 3 * corner;
      const t = n + ROW;
      const b = t + ROW;
      const was = rows[n + 7];
      const normal = Math.max(0, was + (leaving[corner] - along(n, 0)) * rows[n + 6]);
      rows[n + 7] = normal;
      push(n, 0, normal - was);
      const wasT = rows[t + 7];
      const wasB = rows[b + 7];
      let jt = wasT - along(t, 1) * rows[t + 6];
      let jb = wasB - along(b, 2) * rows[b + 6];
      const most = friction * normal;
      const across = Math.sqrt(jt * jt + jb * jb);
      if (across > most) {
        jt *= most / across;
        jb *= most / across;
      }
      rows[t + 7] = jt;
      rows[b + 7] = jb;
      push(t, 1, jt - wasT);
      push(b, 2, jb - wasB);
    }
  }
  velocity[a] = vx;
  velocity[a + 1] = vy;
  velocity[a + 2] = vz;
  spin[a] = sx;
  spin[a + 1] = sy;
  spin[a + 2] = sz;
  const out = reach - distance;
  position[a] += nx * out;
  position[a + 1] += ny * out;
  position[a + 2] += nz * out;
  return true;
}

// The normal, and two unit directions across the plane at right angles to it and each other
function setDirections(nx: number, ny: number, nz: number): void {
  // Off whichever of the world's x and y lies farther from the normal
  const flat = Math.abs(ny) > 0.7;
  const along = flat ? nx : ny;
  let tx = (flat ? 1 : 0) - along * nx;
  let ty = (flat ? 0 : 1) - along * ny;
  let tz = -along * nz;
  const unit = 1 / Math.sqrt(tx * tx + ty * ty + tz * tz);
  tx *= unit;
  ty *= unit;
  tz *= unit;
  directions[0] = nx;
  directions[1] = ny;
  directions[2] = nz;
  directions[3] = tx;
  directions[4] = ty;
  directions[5] = tz;
  directions[6] = ny * tz - nz * ty;
  directions[7] = nz * tx - nx * tz;
  directions[8] = nx * ty - ny * tx;
}
