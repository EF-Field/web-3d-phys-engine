import type { MoveIntentComponent } from '../../components/movement/MoveIntentComponent';
import { wrapAngle } from './angles';

/** How far a head turns to either side of the body it sits on, radians. */
export const NECK_TURN = Math.PI / 3;

type Ask = Pick<MoveIntentComponent, 'direction' | 'aim'>;

/** The yaw of the way the eyes are held on (MoveIntentComponent.aim); undefined without one. */
export function aimYawOf({ aim }: Pick<Ask, 'aim'>): number | undefined {
  return aim[0] !== 0 || aim[1] !== 0 ? Math.atan2(aim[0], aim[1]) : undefined;
}

/**
 * The yaw a body turns to as it goes toward `heading`: the heading itself, unless the eyes are
 * held on a way the head could not turn back to from there; then that way.
 */
export function facingYaw(heading: number, aim: number | undefined): number {
  return aim !== undefined && Math.abs(wrapAngle(heading - aim)) > NECK_TURN ? aim : heading;
}

/** The asked direction's angle off the aim, when the body keeps to the aim as it goes there. */
export function strafeAngle(ask: Ask): number | undefined {
  const aim = aimYawOf(ask);
  const [dx, dz] = ask.direction;
  if (aim === undefined || (dx === 0 && dz === 0)) return undefined;
  const heading = Math.atan2(dx, dz);
  return facingYaw(heading, aim) === heading ? undefined : wrapAngle(heading - aim);
}

/** `yaw`, brought to where the head can still turn to the aim. */
export function withinNeck(yaw: number, aim: number): number {
  const off = wrapAngle(yaw - aim);
  return Math.abs(off) > NECK_TURN ? wrapAngle(aim + Math.sign(off) * NECK_TURN) : yaw;
}
