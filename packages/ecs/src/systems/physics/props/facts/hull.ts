// Squared distance from the point p to the segment ab
function segmentDistance2(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const length2 = abx * abx + aby * aby + abz * abz;
  const along =
    length2 > 0
      ? Math.min(1, Math.max(0, ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / length2))
      : 0;
  return (px - ax - abx * along) ** 2 + (py - ay - aby * along) ** 2 + (pz - az - abz * along) ** 2;
}

/** How far `p` lies from the segment `a` → `b`. */
export function segmentDistance(
  p: ArrayLike<number>,
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): number {
  return Math.sqrt(segmentDistance2(p[0], p[1], p[2], a[0], a[1], a[2], b[0], b[1], b[2]));
}

// Squared distance from the point p to the triangle abc: the closest point by the region of the
// triangle p lies over (Ericson, Real-Time Collision Detection, 5.1.5)
function triangleDistance2(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  let qx: number;
  let qy: number;
  let qz: number;
  const vc = d1 * d4 - d3 * d2;
  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  const vb = d5 * d2 - d1 * d6;
  const va = d3 * d6 - d5 * d4;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    // Along an edge with no length either end is the nearest
    const v = d1 > d3 ? d1 / (d1 - d3) : 0;
    qx = ax + abx * v;
    qy = ay + aby * v;
    qz = az + abz * v;
  } else if (d6 >= 0 && d5 <= d6) {
    return cpx * cpx + cpy * cpy + cpz * cpz;
  } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 > d6 ? d2 / (d2 - d6) : 0;
    qx = ax + acx * w;
    qy = ay + acy * w;
    qz = az + acz * w;
  } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const span = d4 - d3 + (d5 - d6);
    const w = span > 0 ? (d4 - d3) / span : 0;
    qx = bx + (cx - bx) * w;
    qy = by + (cy - by) * w;
    qz = bz + (cz - bz) * w;
  } else {
    const sum = va + vb + vc;
    // A triangle with no area is its longest edge: whichever of the three lies nearest
    if (sum === 0) {
      return Math.min(
        segmentDistance2(px, py, pz, ax, ay, az, bx, by, bz),
        segmentDistance2(px, py, pz, ax, ay, az, cx, cy, cz),
        segmentDistance2(px, py, pz, bx, by, bz, cx, cy, cz),
      );
    }
    const v = vb / sum;
    const w = vc / sum;
    qx = ax + abx * v + acx * w;
    qy = ay + aby * v + acy * w;
    qz = az + abz * v + acz * w;
  }
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}

// Six times the signed volume of the tetrahedron abcd
function volume6(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  dx: number,
  dy: number,
  dz: number,
): number {
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  const wx = dx - ax;
  const wy = dy - ay;
  const wz = dz - az;
  return ux * (vy * wz - vz * wy) - uy * (vx * wz - vz * wx) + uz * (vx * wy - vy * wx);
}

/**
 * How far the point (x, y, z) lies from the convex hull of four points (`corners`: three numbers
 * each), 0 inside it. The hull is a tetrahedron, or the flat quad or triangle four points in a
 * plane span: its four triangles cover its surface either way.
 */
export function hullDistance(corners: ArrayLike<number>, x: number, y: number, z: number): number {
  const ax = corners[0];
  const ay = corners[1];
  const az = corners[2];
  const bx = corners[3];
  const by = corners[4];
  const bz = corners[5];
  const cx = corners[6];
  const cy = corners[7];
  const cz = corners[8];
  const dx = corners[9];
  const dy = corners[10];
  const dz = corners[11];
  const whole = volume6(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
  if (whole !== 0) {
    const sign = Math.sign(whole);
    if (
      sign * volume6(x, y, z, bx, by, bz, cx, cy, cz, dx, dy, dz) >= 0 &&
      sign * volume6(ax, ay, az, x, y, z, cx, cy, cz, dx, dy, dz) >= 0 &&
      sign * volume6(ax, ay, az, bx, by, bz, x, y, z, dx, dy, dz) >= 0 &&
      sign * volume6(ax, ay, az, bx, by, bz, cx, cy, cz, x, y, z) >= 0
    ) {
      return 0;
    }
  }
  return Math.sqrt(
    Math.min(
      triangleDistance2(x, y, z, ax, ay, az, bx, by, bz, cx, cy, cz),
      triangleDistance2(x, y, z, ax, ay, az, bx, by, bz, dx, dy, dz),
      triangleDistance2(x, y, z, ax, ay, az, cx, cy, cz, dx, dy, dz),
      triangleDistance2(x, y, z, bx, by, bz, cx, cy, cz, dx, dy, dz),
    ),
  );
}
