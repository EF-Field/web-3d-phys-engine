import { quat, vec3, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';
import type { RigidPropKind } from '../../components/physics/RigidPropsComponent';
import { type AirFlowSample, airFlowVelocity } from './airFlow';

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
// Von Kármán's constant: a mixing length is this share of the distance to the wall
const KARMAN = 0.41;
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
 * own, `air` the air's at it, both world units a second; `unit` world units a metre; `scale`
 * the prop's size over its kind's (its area goes as scale², its mass as scale³).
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
  scale: number,
  dt: number,
  outForce: vec3,
  outOffset: vec3,
  scratch: { normal: vec3; along: vec3; axis: vec3 },
  ground?: ReadonlyVec3,
  density = AIR_DENSITY,
): void {
  const hx = kind.halfExtents[0] * scale;
  const hz = kind.halfExtents[2] * scale;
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
    vec3.scale(outForce, flow, 0.5 * density * dragArea(kind) * scale * scale * speed);
  }
  // Newtons, then world units
  vec3.scale(outForce, outForce, unit);
  const change = (vec3.length(outForce) * dt) / (kind.mass * scale ** 3);
  if (change > speed * unit) vec3.scale(outForce, outForce, (speed * unit) / change);
}

/**
 * C_d·A, m², of a prop at full drag: a plate broadside to the flow (where the pressure a
 * quarter chord from its leading edge turns it, aeroForce), a body by its mean cross-section
 * (a quarter of a convex body's surface).
 */
function dragArea(kind: AirShape): number {
  const [hx, hy, hz] = kind.halfExtents;
  if (kind.air === 'plate') return PLATE_NORMAL * 4 * hx * hz;
  return BODY_DRAG * 2 * (hx * hy + hy * hz + hx * hz);
}

/**
 * The drag rate of a prop flying whose orientation is not followed (a pile's flying props),
 * per world unit: ½·ρ·C_d·A / m of aeroForce's law at full drag, for the prop drawn `scale`
 * times its kind's size (its area goes as scale², its mass as scale³). A flying plate is
 * broadside to its relative flow, which is also why its fall in still air is a leaf's, slow:
 * √(g / rate).
 */
export function flightDrag(
  kind: AirShape,
  scale: number,
  unit: number,
  density = AIR_DENSITY,
): number {
  return (0.5 * density * dragArea(kind)) / (kind.mass * scale * unit);
}

/**
 * Moves a flying prop at `position` (world units) on by `dt` seconds under `gravity` (world
 * units a second², down) and the drag of the air moving at `air` past it,
 * a = −rate·|v − air|·(v − air): the air's force and nothing apart from it, so a prop thrown
 * through still air loses its speed to it, and one in moving air is carried at the air's
 * velocity. The drag part is solved exactly over the step (dragKept: v_rel / (1 + rate·|v_rel|·dt), and
 * the distance it carries the prop, ln(1 + rate·|v_rel|·dt) / rate), so a fast prop never
 * overshoots the air however long the step.
 */
export function flyThroughAir(
  position: vec3 | [number, number, number],
  velocity: vec3,
  air: ReadonlyVec3,
  rate: number,
  gravity: number,
  dt: number,
): void {
  // Gravity in two halves about the drag, so the fall it settles into is √(g / rate) at any step
  velocity[1] -= 0.5 * gravity * dt;
  const rx = velocity[0] - air[0];
  const ry = velocity[1] - air[1];
  const rz = velocity[2] - air[2];
  const speed = Math.hypot(rx, ry, rz);
  const kept = dragKept(rate, speed, dt);
  // Seconds of the relative motion at its starting speed the step's distance is worth
  const carried = rate * speed > 0 ? -Math.log(kept) / (rate * speed) : dt;
  position[0] += air[0] * dt + rx * carried;
  position[1] += air[1] * dt + ry * carried;
  position[2] += air[2] * dt + rz * carried;
  velocity[0] = air[0] + rx * kept;
  velocity[1] = air[1] + ry * kept;
  velocity[2] = air[2] + rz * kept;
  velocity[1] -= 0.5 * gravity * dt;
}

/**
 * N up the air moving at `air` (m/s) puts on a plate lying flat on a surface: the suction of
 * its flow along the surface over the plate and the pressure of its flow up into the face —
 * aeroForce's ground and normal terms for a plate at rest, face up. `scale` as aeroForce's;
 * `exposure` how much of its face the air takes hold of as it lies (curled, an edge up, half
 * under its neighbours: about 1 for a flat leaf lying free).
 */
export function restingLift(
  kind: AirShape,
  scale: number,
  air: ReadonlyVec3,
  density = AIR_DENSITY,
  exposure = 1,
): number {
  const area = 4 * kind.halfExtents[0] * kind.halfExtents[2] * scale * scale * exposure;
  const along = air[0] * air[0] + air[2] * air[2];
  const up = air[1] * Math.abs(air[1]);
  return 0.5 * density * area * (GROUND_SUCTION * along + PLATE_NORMAL * up);
}

/**
 * The least air speed, m/s, that can lift a plate lying flat: a flow straight up into its face
 * (the larger of restingLift's two coefficients) holding its weight.
 */
export function liftSpeed(
  kind: AirShape,
  scale: number,
  density = AIR_DENSITY,
  gravity = 9.81,
): number {
  const area = 4 * kind.halfExtents[0] * kind.halfExtents[2] * scale * scale;
  const coefficient = Math.max(GROUND_SUCTION, PLATE_NORMAL);
  return Math.sqrt((kind.mass * scale ** 3 * gravity) / (0.5 * density * coefficient * area));
}

/**
 * How a plate lying on top of a heap leaves it in the air at `air` (m/s): the seconds it takes
 * to rise clear of its own layer (`layer`, m) under restingLift less its weight, and the speed
 * up it has then (m/s). Never, while the air does not hold its weight: the one threshold a
 * heap's top has, in any air, whatever moves it. `exposure` as restingLift's.
 */
export function peel(
  kind: AirShape,
  scale: number,
  air: ReadonlyVec3,
  layer: number,
  density = AIR_DENSITY,
  exposure = 1,
  gravity = 9.81,
): { time: number; speed: number } {
  const rise =
    restingLift(kind, scale, air, density, exposure) / (kind.mass * scale ** 3) - gravity;
  if (rise <= 0) return { time: Infinity, speed: 0 };
  const time = Math.sqrt((2 * layer) / rise);
  return { time, speed: rise * time };
}

/**
 * The impulse (kg world-units a second) the air at `air` gives a ball of `radius` world units
 * and `mass` kg moving at `velocity` over `dt`: the drag of a body (BODY_DRAG on its cross-
 * section π·r²), solved over the step as flyThroughAir's (dragKept), so it never takes the ball past the air.
 */
export function ballDrag(
  out: vec3,
  radius: number,
  mass: number,
  velocity: ReadonlyVec3,
  air: ReadonlyVec3,
  unit: number,
  dt: number,
  density = AIR_DENSITY,
): vec3 {
  const metres = radius / unit;
  const rate = (0.5 * density * BODY_DRAG * Math.PI * metres * metres) / (mass * unit);
  vec3.subtract(out, air, velocity);
  const speed = vec3.length(out);
  return vec3.scale(out, out, mass * (1 - dragKept(rate, speed, dt)));
}

/**
 * The share of its speed through the air a body keeps over `dt` seconds under drag alone,
 * a = −rate·|v|·v, starting at `speed`: the exact solution, 1 / (1 + rate·speed·dt).
 */
function dragKept(rate: number, speed: number, dt: number): number {
  return 1 / (1 + rate * speed * dt);
}

/**
 * The size of the gusts the grid of `field` does not resolve at `point` (world units a second):
 * a mixing length times the strain rate, u' = l·|S| (Prandtl). l is κ times the distance from a
 * wall, capped at half a cell, no eddy the grid leaves out being larger: κ·h/2, since a point
 * nearer the floor than half a cell is inside the grid's first cell, whose turbulence the grid
 * holds at that height (a surface layer's gusts hardly change with height through it). |S| is
 * the flow's strain over a cell (central differences); within a cell of the floor at least the
 * shear of the flow along it against the still floor, |u_t| / (h/2), which the grid's free floor
 * does not hold: there the gusts are κ·|u_t|, a log layer's.
 */
export function flowGust(field: AirFlowSample, point: ArrayLike<number>, scratch: vec3[]): number {
  const h = field.cellSize * field.unit;
  const [p, a, b] = scratch;
  const g = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    vec3.set(p, point[0], point[1], point[2]);
    p[axis] += h / 2;
    airFlowVelocity(a, field, p);
    p[axis] -= h;
    airFlowVelocity(b, field, p);
    for (let k = 0; k < 3; k++) g[3 * k + axis] = (a[k] - b[k]) / h;
  }
  let strain = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const s = 0.5 * (g[3 * i + j] + g[3 * j + i]);
      strain += 2 * s * s;
    }
  }
  let rate = Math.sqrt(strain);
  const height = point[1] - field.origin[1];
  if (height < h) {
    airFlowVelocity(a, field, point);
    rate = Math.max(rate, Math.hypot(a[0], a[2]) / (h / 2));
  }
  return KARMAN * (h / 2) * rate;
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
