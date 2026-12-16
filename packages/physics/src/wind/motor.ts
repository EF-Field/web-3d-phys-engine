import type { Point, Vec3 } from '../vec';

/**
 * The air a wind motor moves, steady while it runs, always along the ground (y up):
 * - `ball`: straight out from its place to `radius`, `speed` · min(1, (r / ramp)²) · (1 − (r /
 *   radius)²) at r along the ground; only within `angle` (radians, in all) about its forward, or all
 *   round when that is over half a turn;
 * - `box`: along its forward from its place to `length`, `width` across and `height` tall about
 *   it. With s the share of the length gone, it blows at `speed` · min(1, (s / ramp)²), falling
 *   to nothing over the far half of the length and the outer half of the width; `bothWays`, it
 *   blows backward behind its place too.
 * `inward` turns either round. `ramp` is a length for a ball and a share of the length for a box.
 * Any one unit of length throughout.
 */
export type Motor =
  | {
      kind: 'ball';
      speed: number;
      ramp: number;
      inward: boolean;
      radius: number;
      angle: number;
    }
  | {
      kind: 'box';
      speed: number;
      ramp: number;
      inward: boolean;
      length: number;
      width: number;
      height: number;
      bothWays: boolean;
    };

/** A motor where it runs: its place and the way it faces along the ground, a unit (x, z). */
export interface PlacedMotor {
  at: Point;
  forward: readonly [number, number];
  motor: Motor;
}

/** The motor in a world of `unit` units a metre. */
export function scaled(motor: Motor, unit: number): Motor {
  const speed = motor.speed * unit;
  return motor.kind === 'ball'
    ? { ...motor, speed, ramp: motor.ramp * unit, radius: motor.radius * unit }
    : {
        ...motor,
        speed,
        length: motor.length * unit,
        width: motor.width * unit,
        height: motor.height * unit,
      };
}

// How much of the speed is there `share` of the way to where a motor starts full
function ramped(share: number, ramp: number): number {
  return ramp > 0 ? Math.min(1, (share / ramp) ** 2) : 1;
}

/** Adds the air's velocity at `point` to `out`: whether the motor reaches it. */
export function addVelocity(out: { [axis: number]: number }, placed: PlacedMotor, point: Point) {
  const { at, forward, motor } = placed;
  const dx = point[0] - at[0];
  const dy = point[1] - at[1];
  const dz = point[2] - at[2];
  const along = dx * forward[0] + dz * forward[1];
  const turn = motor.inward ? -1 : 1;
  if (motor.kind === 'ball') {
    const { radius } = motor;
    if (dx * dx + dy * dy + dz * dz > radius * radius) return false;
    const r = Math.hypot(dx, dz);
    if (r === 0) return false;
    if (motor.angle <= Math.PI && along / r < Math.cos(motor.angle / 2) - 1e-9) return false;
    const speed = motor.speed * ramped(r, motor.ramp) * (1 - (r / radius) ** 2) * turn;
    out[0] += (dx / r) * speed;
    out[2] += (dz / r) * speed;
    return true;
  }
  const side = Math.abs(dx * forward[1] - dz * forward[0]) / (motor.width / 2);
  const share = Math.abs(along) / motor.length;
  if (share > 1 || side > 1 || Math.abs(dy) > motor.height / 2) return false;
  if (along < 0 && !motor.bothWays) return false;
  const fade = Math.min(1, 2 - 2 * share, 2 - 2 * side);
  const speed = motor.speed * ramped(share, motor.ramp) * fade * turn * (along < 0 ? -1 : 1);
  out[0] += forward[0] * speed;
  out[2] += forward[1] * speed;
  return true;
}

/** The box about all the air a motor moves. */
export function bounds({ at, forward, motor }: PlacedMotor): [Vec3, Vec3] {
  if (motor.kind === 'ball') {
    const r = motor.radius;
    return [
      [at[0] - r, at[1] - r, at[2] - r],
      [at[0] + r, at[1] + r, at[2] + r],
    ];
  }
  const { length, width, height, bothWays } = motor;
  const back = bothWays ? -length : 0;
  const [fx, fz] = forward;
  const sideX = (Math.abs(fz) * width) / 2;
  const sideZ = (Math.abs(fx) * width) / 2;
  return [
    [
      at[0] + Math.min(fx * back, fx * length) - sideX,
      at[1] - height / 2,
      at[2] + Math.min(fz * back, fz * length) - sideZ,
    ],
    [
      at[0] + Math.max(fx * back, fx * length) + sideX,
      at[1] + height / 2,
      at[2] + Math.max(fz * back, fz * length) + sideZ,
    ],
  ];
}
