import type { MovementTuning } from '../../components/movement/CharacterMovementComponent';
import type { Gait } from '../../components/movement/MoveIntentComponent';
import { wrapAngle } from './angles';

// The character movement model — grounded acceleration and braking, takeoff, air control and facing
// — on the ground plane: velocities are world x / z. Lengths are whatever unit the tuning is in.

type Planar = [number, number];

const NO_INPUT = 1e-5;
// A velocity whose square is above this share of its cap's square is over the cap, and brakes
// down to it
export const OVER_CAP = 1.01;

function length(v: readonly [number, number]): number {
  return Math.hypot(v[0], v[1]);
}

function scaleTo(v: Planar, magnitude: number): void {
  const l = length(v);
  if (l > 0) {
    v[0] *= magnitude / l;
    v[1] *= magnitude / l;
  }
}

/**
 * Brakes a velocity with no one asking it on: a constant deceleration along it plus a drag in
 * proportion to it, stopping rather than reversing, and stopping outright below 0.1 units/s.
 */
export function brakeGround(v: Planar, tuning: MovementTuning, dt: number): void {
  if (dt <= 0) return;
  const speed = length(v);
  if (speed === 0) return;
  const d = Math.max(tuning.brakingDeceleration, 0);
  const friction = Math.max(tuning.brakingFriction, 0);
  const x = v[0] + dt * (-d * (v[0] / speed) - friction * v[0]);
  const z = v[1] + dt * (-d * (v[1] / speed) - friction * v[1]);
  const kept = x * v[0] + z * v[1] > 0 && x * x + z * z > 1e-5 && (d === 0 || x * x + z * z > 0.01);
  v[0] = kept ? x : 0;
  v[1] = kept ? z : 0;
}

/**
 * Moves the ground velocity on by `dt`: an asked direction (unit, or zero) accelerates it at the
 * gait's acceleration while the gait's friction swings what does not point that way round to it,
 * capped at `cap`; without an ask, or above the cap, it brakes. The stick's magnitude sets nothing:
 * only the direction counts.
 */
export function groundVelocity(
  v: Planar,
  direction: readonly [number, number],
  gait: Gait,
  cap: number,
  tuning: MovementTuning,
  dt: number,
): void {
  const asked = Math.abs(direction[0]) >= NO_INPUT || Math.abs(direction[1]) >= NO_INPUT;
  const accel = tuning.acceleration[gait];
  const ax = asked ? direction[0] * accel : 0;
  const az = asked ? direction[1] * accel : 0;
  const exceeding = v[0] * v[0] + v[1] * v[1] > OVER_CAP * cap * cap;
  if (!asked || exceeding) {
    const [x, z] = v;
    brakeGround(v, tuning, dt);
    // Braked from above the cap to below it while still asked on: held at the cap
    if (exceeding && length(v) < cap && ax * x + az * z > 0) scaleTo(v, cap);
  }
  if (!asked) return;
  const speed = length(v);
  const swing = Math.min(tuning.friction[gait] * dt, 1);
  v[0] += -(v[0] - direction[0] * speed) * swing + ax * dt;
  v[1] += -(v[1] - direction[1] * speed) * swing + az * dt;
  if (length(v) > cap) scaleTo(v, cap);
}

/**
 * The ground velocity a jump leaves with: along the asked direction at the takeoff speed of the
 * gait it was asked in; straight up without an ask or from a stand.
 */
export function takeoffVelocity(
  v: Planar,
  direction: readonly [number, number],
  gait: Gait,
  tuning: MovementTuning,
): void {
  if (length(v) <= NO_INPUT) return;
  const asked = length(direction);
  const speed = Math.min(tuning.takeoffSpeed[gait], tuning.maxTakeoffSpeed);
  v[0] = asked > 0 ? (direction[0] / asked) * speed : 0;
  v[1] = asked > 0 ? (direction[1] / asked) * speed : 0;
}

/**
 * Moves the flight's ground velocity on by `dt`: the asked direction (its length the share asked)
 * accelerates it, never past the gait's air speed or its own speed if faster; without an ask it
 * slows, and above the air speed it slows toward it.
 */
export function airVelocity(
  v: Planar,
  direction: readonly [number, number],
  gait: Gait,
  tuning: MovementTuning,
  dt: number,
): void {
  const asked = Math.abs(direction[0]) >= NO_INPUT || Math.abs(direction[1]) >= NO_INPUT;
  const max = tuning.airMaxSpeed[gait];
  const [x0, z0] = v;
  const speed0 = length(v);
  const exceeding = speed0 * speed0 > OVER_CAP * max * max;
  if (asked) {
    v[0] += direction[0] * tuning.airAcceleration * dt;
    v[1] += direction[1] * tuning.airAcceleration * dt;
    const limit = Math.max(max, speed0);
    if (length(v) > limit) scaleTo(v, limit);
  }
  if (!asked || exceeding) {
    const d = (asked ? tuning.airSteeringDeceleration : tuning.airDeceleration)[gait];
    const speed = length(v);
    if (speed > 0) scaleTo(v, Math.max(speed - d * dt, 0));
    const along = v[0] * x0 + v[1] * z0;
    if (along < 0 || speed - d * dt <= 0) {
      v[0] = v[1] = 0;
    } else if (exceeding && length(v) < max) {
      scaleTo(v, max);
    }
  }
}

/**
 * Unity's Mathf.SmoothDampAngle with no speed limit, radians: eases `current` toward `target`
 * the short way round with a critically damped spring of `smoothTime`, carrying its rate in
 * `rate`. Returns the new angle and rate.
 */
export function smoothDampAngle(
  current: number,
  target: number,
  rate: number,
  smoothTime: number,
  dt: number,
): [number, number] {
  const goal = current + wrapAngle(target - current);
  const time = Math.max(0.0001, smoothTime);
  const omega = 2 / time;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - goal;
  const temp = (rate + omega * change) * dt;
  let nextRate = (rate - omega * temp) * decay;
  let next = goal + (change + temp) * decay;
  // Never past the goal
  if (goal - current > 0 === next > goal) {
    next = goal;
    nextRate = dt > 0 ? (next - goal) / dt : 0;
  }
  return [next, nextRate];
}

export interface Fall {
  height: number;
  verticalSpeed: number;
  // Seconds left of the apex's own gravity
  apexIn: number;
}

/**
 * Plays `dt` of a flight's height: rising under `gravity`, held at the apex under `apexGravity` for
 * `apexTime`, falling under `fallingGravity` no faster than `maxFallingSpeed`. Returns whether it
 * came down to `floor` (by default the height it left from), where it stops; a flight whose landing
 * the collision world decides passes -Infinity and is never stopped here.
 */
export function fall(state: Fall, tuning: MovementTuning, dt: number, floor = 0): boolean {
  let left = dt;
  while (left > 0) {
    const vy = state.verticalSpeed;
    let step = left;
    let g: number;
    if (state.apexIn > 0) {
      g = tuning.apexGravity;
      step = Math.min(step, state.apexIn);
    } else {
      g = vy < 0 ? tuning.fallingGravity : tuning.gravity;
    }
    // Stop at the apex, where the apex's gravity takes over
    if (vy > 0 && g > 0) step = Math.min(step, vy / g);
    let next = Math.max(vy - g * step, -tuning.maxFallingSpeed);
    const apex = vy > 0 && next <= 0;
    if (apex) next = 0;
    state.height += ((vy + next) / 2) * step;
    if (state.apexIn > 0) state.apexIn = Math.max(state.apexIn - step, 0);
    if (apex) state.apexIn = tuning.apexTime;
    state.verticalSpeed = next;
    left -= step;
    if (state.height <= floor && state.verticalSpeed < 0) {
      state.height = floor;
      state.verticalSpeed = 0;
      state.apexIn = 0;
      return true;
    }
    // A flight that neither rises nor falls (no gravity) has nothing more to play
    if (step === 0) break;
  }
  return false;
}

/**
 * Plays `dt` of a flight's height moved by something other than gravity: by `step` units (a
 * clip's root motion), or, without one, by a straight drop at `speed`. Returns whether it came
 * down to `floor`, where it stops (see fall).
 */
export function carry(
  state: Fall,
  step: number | undefined,
  speed: number,
  dt: number,
  floor = 0,
): boolean {
  const moved = step ?? -speed * dt;
  state.verticalSpeed = dt > 0 ? moved / dt : 0;
  state.apexIn = 0;
  state.height += moved;
  if (state.height > floor || moved >= 0) return false;
  state.height = floor;
  state.verticalSpeed = 0;
  return true;
}

/**
 * Turns the facing toward the asked direction in the air: at a turn speed that starts high on the
 * jump and settles to its maximum while asked, dying away without an ask. Returns the new yaw;
 * `speed` is the turn speed, carried in the state.
 */
export function airTurn(
  yaw: number,
  direction: readonly [number, number],
  state: { airTurnSpeed: number },
  tuning: MovementTuning,
  dt: number,
): number {
  const asked = Math.abs(direction[0]) >= NO_INPUT || Math.abs(direction[1]) >= NO_INPUT;
  const { acceleration, deceleration, max } = tuning.airTurn;
  let speed = state.airTurnSpeed;
  if (speed < max) {
    speed = Math.min(Math.max(speed + (asked ? 1 : -1) * acceleration * dt, 0), max);
  } else {
    speed -= deceleration * dt;
    if (asked) speed = Math.max(speed, max);
  }
  state.airTurnSpeed = speed;
  if (!asked) return yaw;
  const turn = wrapAngle(Math.atan2(direction[0], direction[1]) - yaw);
  const step = speed * dt;
  return wrapAngle(yaw + Math.max(-step, Math.min(step, turn)));
}
