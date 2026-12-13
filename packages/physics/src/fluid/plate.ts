import { vec3, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';

// A thin plate in its own frame: its face's normal is +y, its half width along x, its half
// length along z.

// Force coefficients: the flow's pressure across the face, and skin friction along it
export const NORMAL = 1.2;
export const SKIN = 0.05;
// Suction on a plate lying on a surface while the flow runs over it and not under it
// (Bernoulli: the pressure drop of the flow above), as a coefficient of its dynamic pressure
export const GROUND_SUCTION = 0.5;
// Where a plate's pressure acts: a quarter of its chord from the edge the flow meets first
export const CENTER_OF_PRESSURE = 0.25;

const UP: ReadonlyVec3 = [0, 1, 0];
const X: ReadonlyVec3 = [1, 0, 0];
const Z: ReadonlyVec3 = [0, 0, 1];

/** m² of one face of a plate of half width and half length (m). */
export function area(halfWidth: number, halfLength: number): number {
  return 4 * halfWidth * halfLength;
}

/** C_d·A, m², of a plate broadside to the flow: the most drag it has, where a flow turns it. */
export function dragArea(halfWidth: number, halfLength: number): number {
  return NORMAL * area(halfWidth, halfLength);
}

/**
 * C_d·A, m², of a plate tumbling through the flow, every way it can face as likely as another:
 * the mean of `force`'s drag over them. Across its face the drag goes as |cos θ|³ of the angle
 * from the flow to its normal, whose mean is a quarter; along it as sin² θ, whose mean is two
 * thirds.
 */
export function tumblingDragArea(halfWidth: number, halfLength: number): number {
  return (NORMAL / 4 + (2 * SKIN) / 3) * area(halfWidth, halfLength);
}

/**
 * N a fluid of `density` moving at `flow` (m/s, the fluid's velocity less the plate's) puts on
 * a plate turned by `rotation`, and where on it the force acts as an offset from its center (m):
 * the pressure of the flow across its face, along its normal, which lifts and tips it as much
 * as it pushes, plus skin friction along it, acting a quarter chord from its leading edge, so
 * the flow turns it broadside.
 */
export function force(
  outForce: vec3,
  outOffset: vec3,
  rotation: ReadonlyQuat,
  halfWidth: number,
  halfLength: number,
  flow: ReadonlyVec3,
  density: number,
  scratch: { normal: vec3; along: vec3; axis: vec3 },
): void {
  vec3.zero(outForce);
  vec3.zero(outOffset);
  const normal = vec3.transformQuat(scratch.normal, UP, rotation);
  const across = vec3.dot(flow, normal);
  const along = vec3.scaleAndAdd(scratch.along, flow, normal, -across);
  const face = area(halfWidth, halfLength);
  const alongSpeed = vec3.length(along);
  vec3.scale(outForce, normal, 0.5 * density * NORMAL * face * across * Math.abs(across));
  vec3.scaleAndAdd(outForce, outForce, along, 0.5 * density * SKIN * face * alongSpeed);
  if (alongSpeed > 0) {
    // The chord along the flow: the plate's extent in that direction
    const u = vec3.transformQuat(scratch.axis, X, rotation);
    const chordX = Math.abs(vec3.dot(along, u)) / alongSpeed;
    vec3.transformQuat(u, Z, rotation);
    const chordZ = Math.abs(vec3.dot(along, u)) / alongSpeed;
    const chord = 2 * (chordX * halfWidth + chordZ * halfLength);
    vec3.scale(outOffset, along, (-CENTER_OF_PRESSURE * chord) / alongSpeed);
  }
}

/**
 * Adds to `outForce` the suction (N, along the surface's normal `ground`) of a fluid running at
 * `wind` (m/s, its own velocity, not relative to the plate) over a plate of `area` m² lying on
 * the surface: the flow along the surface draws it, the flow into the surface does not.
 */
export function addGroundSuction(
  outForce: vec3,
  ground: ReadonlyVec3,
  wind: ReadonlyVec3,
  area: number,
  density: number,
): vec3 {
  const into = vec3.dot(wind, ground);
  const over = Math.max(0, vec3.squaredLength(wind) - into * into);
  return vec3.scaleAndAdd(outForce, outForce, ground, 0.5 * density * GROUND_SUCTION * area * over);
}

/**
 * N up a fluid moving at `wind` (m/s) puts on a plate of `area` m² lying flat on a surface:
 * the suction of its flow along the surface over the plate and the pressure of its flow up
 * into the face, the ground and normal terms of force and addGroundSuction for a plate at
 * rest, face up.
 */
export function restingLift(area: number, wind: ReadonlyVec3, density: number): number {
  const along = wind[0] * wind[0] + wind[2] * wind[2];
  const up = wind[1] * Math.abs(wind[1]);
  return 0.5 * density * area * (GROUND_SUCTION * along + NORMAL * up);
}

/**
 * The least fluid speed, m/s, that can lift a plate of `mass` kg and `area` m² lying flat: a
 * flow straight up into its face (the larger of restingLift's two coefficients) holding its
 * weight under `gravity`.
 */
export function liftSpeed(mass: number, area: number, density: number, gravity: number): number {
  const coefficient = Math.max(GROUND_SUCTION, NORMAL);
  return Math.sqrt((mass * gravity) / (0.5 * density * coefficient * area));
}
