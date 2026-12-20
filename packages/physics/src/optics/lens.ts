// A thin lens focused at one distance: what lies off it is imaged as a disc, the circle of
// confusion, rather than a point.

/**
 * m: the diameter, on the sensor, of the circle a point infinitely far away is imaged as, by a
 * lens of `focalLength` m at the f-number `aperture` focused `distance` m away:
 * f² / (N·(S − f)). A lens cannot focus nearer than its focal length; there it is Infinity.
 */
export function circleAtInfinity(focalLength: number, aperture: number, distance: number): number {
  if (distance <= focalLength) return Infinity;
  return (focalLength * focalLength) / (aperture * (distance - focalLength));
}

/**
 * The circle of a point `depth` away as a multiple of the one at infinity: 1 − S/d, with the
 * focus and the depth in any one unit. Negative in front of the focus, −1 at half its distance.
 */
export function circleShare(focus: number, depth: number): number {
  return 1 - focus / depth;
}

/** m: the height of the sensor on which a lens of `focalLength` m sees `fov` rad vertically. */
export function sensorHeight(focalLength: number, fov: number): number {
  return 2 * focalLength * Math.tan(fov / 2);
}
