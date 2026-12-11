import { quat, vec3, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';
import type { RigidPropKind } from '../../components/physics/RigidPropsComponent';

/** What the air acts on: a prop kind's size, weight and shape. */
export type AirShape = Pick<RigidPropKind, 'halfExtents' | 'mass' | 'air'>;

// kg/m³ of air at sea level, where nothing says otherwise
export const AIR_DENSITY = 1.2;
// Force coefficients: a flat plate across the flow (pressure on its face), along it (skin
// friction), and a compact body's drag
const PLATE_NORMAL = 1.2;
const PLATE_SKIN = 0.05;
const BODY_DRAG = 1.05;
// Suction on a plate lying on a surface while air runs over it and not under it (Bernoulli:
// the pressure drop of the flow above), as a coefficient of its dynamic pressure
const GROUND_SUCTION = 0.5;
// Where a plate's pressure acts: a quarter of its chord from the edge the air meets first
const CENTER_OF_PRESSURE = 0.25;
const UP: ReadonlyVec3 = [0, 1, 0];
const X: ReadonlyVec3 = [1, 0, 0];
const Z: ReadonlyVec3 = [0, 0, 1];

/** Moving air around a point: at `velocity` at the center, fading out to `radius`. */
export interface AirSource {
  center: vec3;
  radius: number;
  velocity: vec3;
}

/**
 * A blast's air: a shell running out from `center`, its front `front` from it. Behind the front
 * the air flows away from the center, at `peak` right at the front and dying away to still air
 * `width` behind it (the pressure pulse of a blast wave: a sharp rise, then a fall).
 */
export interface BlastWave {
  center: vec3;
  front: number;
  width: number;
  peak: number;
}

/** A vector field of zero mean, about unit size, that varies smoothly over space and time. */
export type Turbulence = (out: vec3, point: ReadonlyVec3) => vec3;

/**
 * The air's velocity at `point`, world units a second: each source's velocity weighted by how
 * near its center the point is (smoothstep from the center out to its radius), plus a
 * turbulent part `turbulence` times as large as each source's speed — the wake of a moving body
 * swirls, which is what tips a leaf lying flat in a flow along the ground. Each blast wave
 * adds its outward flow where its shell is.
 */
export function airAt(
  out: vec3,
  point: ReadonlyVec3,
  sources: readonly AirSource[],
  waves: readonly BlastWave[],
  turbulence: number,
  field: Turbulence,
  swirl: vec3,
): vec3 {
  vec3.zero(out);
  let gust = 0;
  for (const source of sources) {
    const d = vec3.distance(point, source.center) / source.radius;
    if (d >= 1) continue;
    const weight = 1 - d * d * (3 - 2 * d);
    vec3.scaleAndAdd(out, out, source.velocity, weight);
    gust += weight * vec3.length(source.velocity);
  }
  for (const wave of waves) {
    const d = vec3.distance(point, wave.center);
    const behind = (wave.front - d) / wave.width;
    if (behind < 0 || behind >= 1 || d === 0) continue;
    const speed = wave.peak * (1 - behind);
    vec3.scaleAndAdd(out, out, vec3.subtract(swirl, point, wave.center), speed / d);
    gust += speed;
  }
  if (gust > 0 && turbulence > 0) {
    vec3.scaleAndAdd(out, out, field(swirl, point), gust * turbulence);
  }
  return out;
}

/**
 * The force moving air puts on a prop, world units (kilogram world-units a second²), and where
 * on it the force acts, as an offset from its center (world units). A plate takes the pressure
 * of the flow across its face, along its normal — which lifts and tips it as much as it pushes —
 * plus a little skin friction along it, acting a quarter chord from its leading edge, so the flow
 * turns it broadside; a body takes drag along the flow at its center. `velocity` is the prop's
 * own, `air` the air's at it, both world units a second; `unit` world units a metre.
 *
 * A plate lying on a surface (`ground`: the surface's normal, when one lies within a chord under
 * it) is also drawn off it by the air running over it along the surface: still, the plate stays
 * put; a gust lifts it. The air's own speed over the ground draws it, not its speed relative to
 * the plate. `density` is the air's, kg/m³.
 *
 * Drag can at most bring the prop to the air's speed: over `dt` the force never changes its
 * velocity by more than the difference, which keeps a light leaf in a strong gust from
 * overshooting the flow.
 */
export function aeroForce(
  kind: AirShape,
  rotation: ReadonlyQuat,
  velocity: ReadonlyVec3,
  air: ReadonlyVec3,
  unit: number,
  dt: number,
  outForce: vec3,
  outOffset: vec3,
  scratch: { normal: vec3; along: vec3; axis: vec3 },
  ground?: ReadonlyVec3,
  density = AIR_DENSITY,
): void {
  const [hx, hy, hz] = kind.halfExtents;
  // Relative flow, metres a second
  const flow = vec3.subtract(outForce, air, velocity);
  vec3.scale(flow, flow, 1 / unit);
  const speed = vec3.length(flow);
  vec3.zero(outOffset);
  if (speed === 0) return;
  if (kind.air === 'plate') {
    const normal = vec3.transformQuat(scratch.normal, UP, rotation);
    const across = vec3.dot(flow, normal);
    const along = vec3.scaleAndAdd(scratch.along, flow, normal, -across);
    const area = 4 * hx * hz;
    const alongSpeed = vec3.length(along);
    // Pressure on the face along the normal, friction along the plate
    vec3.scale(outForce, normal, 0.5 * density * PLATE_NORMAL * area * across * Math.abs(across));
    vec3.scaleAndAdd(outForce, outForce, along, 0.5 * density * PLATE_SKIN * area * alongSpeed);
    if (alongSpeed > 0) {
      // The chord along the flow: the plate's extent in that direction
      const u = vec3.transformQuat(scratch.axis, X, rotation);
      const chordX = Math.abs(vec3.dot(along, u)) / alongSpeed;
      vec3.transformQuat(u, Z, rotation);
      const chordZ = Math.abs(vec3.dot(along, u)) / alongSpeed;
      const chord = 2 * (chordX * hx + chordZ * hz);
      vec3.scale(outOffset, along, (-CENTER_OF_PRESSURE * chord * unit) / alongSpeed);
    }
    if (ground) {
      // The flow over the plate along the surface: the air's own across the ground, not the
      // plate's sliding (a leaf skating over still air is not drawn off the ground)
      const wind = vec3.scale(scratch.axis, air, 1 / unit);
      const into = vec3.dot(wind, ground);
      const over = Math.max(0, vec3.squaredLength(wind) - into * into);
      vec3.scaleAndAdd(outForce, outForce, ground, 0.5 * density * GROUND_SUCTION * area * over);
    }
  } else {
    // A convex body's mean cross-section is a quarter of its surface
    const area = 2 * (hx * hy + hy * hz + hx * hz);
    vec3.scale(outForce, flow, 0.5 * density * BODY_DRAG * area * speed);
  }
  // Newtons, then world units
  vec3.scale(outForce, outForce, unit);
  const change = (vec3.length(outForce) * dt) / kind.mass;
  if (change > speed * unit) vec3.scale(outForce, outForce, (speed * unit) / change);
}

/**
 * The velocity that carries a body from `from` to `to` in `time` seconds under `gravity`
 * (world units a second², pulling down): a ballistic throw.
 */
export function throwVelocity(
  out: vec3,
  from: ReadonlyVec3,
  to: ReadonlyVec3,
  time: number,
  gravity: number,
): vec3 {
  vec3.subtract(out, to, from);
  vec3.scale(out, out, 1 / time);
  out[1] += (gravity * time) / 2;
  return out;
}

/** The rotation of a rapier body as gl-matrix's. */
export function quatOf(out: quat, r: { x: number; y: number; z: number; w: number }): quat {
  return quat.set(out, r.x, r.y, r.z, r.w);
}
