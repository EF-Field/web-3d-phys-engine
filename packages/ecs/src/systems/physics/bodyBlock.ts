import type { Vec3 } from '../../types/types';

/** An upright body as another meets it: round, about `center`, world units. */
export interface UprightBody {
  center: Vec3;
  radius: number;
  height: number;
}

/**
 * The move `desired` of a body from where it is, held off the bodies in its way: it stops where
 * it touches the first and slides round it, the rest of its way along the two bodies' tangent.
 * One that is in another already (it came in there, or landed on it) goes no deeper and is let
 * out by `out` a move. Bodies over or under each other do not meet.
 */
export function moveAround(
  body: UprightBody,
  desired: Vec3,
  others: readonly UprightBody[],
  out: number,
): Vec3 {
  let mx = desired[0];
  let mz = desired[2];
  // Round one may lead into the next: as many goes as bodies that can hold it between them
  for (let go = 0; go < 3; go++) {
    let first: UprightBody | undefined;
    let when = 1;
    for (const other of others) {
      if (Math.abs(other.center[1] - body.center[1]) >= (other.height + body.height) / 2) continue;
      const t = touches(body, other, mx, mz);
      if (t < when) {
        when = t;
        first = other;
      }
    }
    if (!first) break;
    const x = body.center[0] + mx * when - first.center[0];
    const z = body.center[2] + mz * when - first.center[2];
    const distance = Math.hypot(x, z);
    const nx = distance > 0 ? x / distance : 1;
    const nz = distance > 0 ? z / distance : 0;
    const rest = (1 - when) * (mx * nx + mz * nz);
    const deep = first.radius + body.radius - distance;
    const back = Math.min(Math.max(deep, 0), out) - Math.min(rest, 0);
    mx += nx * back;
    mz += nz * back;
  }
  return [mx, desired[1], mz];
}

// The share of the way (mx, mz) at which the body comes to touch the other, 0 for one in it
// that does not leave it fast enough by itself; 1 and more for one that never does
function touches(body: UprightBody, other: UprightBody, mx: number, mz: number): number {
  const x = body.center[0] - other.center[0];
  const z = body.center[2] - other.center[2];
  const reach = body.radius + other.radius;
  const c = x * x + z * z - reach * reach;
  const b = x * mx + z * mz;
  // A hair inside is touching: what stopped there slides on
  if (c < -1e-4 * reach * reach) return Math.hypot(x + mx, z + mz) >= reach && b > 0 ? 1 : 0;
  if (b >= 0) return 1;
  const a = mx * mx + mz * mz;
  const root = b * b - a * c;
  if (root <= 0) return 1;
  return Math.max(0, (-b - Math.sqrt(root)) / a);
}
