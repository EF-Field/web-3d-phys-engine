/**
 * The share of the way to its target a value moves over `dt` seconds when it closes the gap
 * at a rate proportional to the gap, `timeConstant` seconds being the time the gap takes to
 * fall to 1/e: 1 − e^(−dt/τ), the same whatever the frame rate. No time constant snaps.
 */
export function approach(dt: number, timeConstant: number): number {
  return timeConstant > 0 ? 1 - Math.exp(-dt / timeConstant) : 1;
}
