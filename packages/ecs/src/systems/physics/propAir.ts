import { Physics } from '@physics';
import { quat, vec3, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';
import type { RigidPropKind } from '../../components/physics/RigidPropsComponent';
import { type AirFlowSample, airFlowVelocity } from './airFlow';

/** What the air acts on: a prop kind's size, weight and shape. */
export type AirShape = Pick<RigidPropKind, 'halfExtents' | 'mass' | 'air'>;

// A clump of loose props is rough and porous: it takes a cube's drag, not a smooth ball's
const CLUMP_DRAG = Physics.Fluid.Box.DRAG;
// Von Kármán's constant: a mixing length is this share of the distance to the wall
const KARMAN = 0.41;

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
  scratch: { flow: vec3; normal: vec3; along: vec3; axis: vec3 },
  ground?: ReadonlyVec3,
  density = Physics.const.AIR_DENSITY,
): void {
  // Relative flow, metres a second
  const flow = vec3.subtract(scratch.flow, air, velocity);
  vec3.scale(flow, flow, 1 / unit);
  const speed = vec3.length(flow);
  vec3.zero(outForce);
  vec3.zero(outOffset);
  if (speed === 0) return;
  if (kind.air === 'plate') {
    const hx = kind.halfExtents[0] * scale;
    const hz = kind.halfExtents[2] * scale;
    Physics.Fluid.Plate.force(outForce, outOffset, rotation, hx, hz, flow, density, scratch);
    if (ground) {
      // The flow over the plate along the surface: the air's own across the ground, not the
      // plate's sliding (a leaf skating over still air is not drawn off the ground)
      const wind = vec3.scale(scratch.axis, air, 1 / unit);
      Physics.Fluid.Plate.addGroundSuction(
        outForce,
        ground,
        wind,
        Physics.Fluid.Plate.area(hx, hz),
        density,
      );
    }
  } else {
    Physics.Fluid.dragForce(outForce, density, dragArea(kind, scale), flow);
  }
  // Newtons and metres, then world units
  vec3.scale(outForce, outForce, unit);
  vec3.scale(outOffset, outOffset, unit);
  const change = (vec3.length(outForce) * dt) / (kind.mass * scale ** 3);
  if (change > speed * unit) vec3.scale(outForce, outForce, (speed * unit) / change);
}

/**
 * C_d·A, m², of a prop drawn `scale` times its kind's size at full drag: a plate broadside to
 * the flow (where the pressure a quarter chord from its leading edge turns it, aeroForce), a
 * body by its mean cross-section.
 */
function dragArea(kind: AirShape, scale: number): number {
  const [hx, hy, hz] = kind.halfExtents;
  const area =
    kind.air === 'plate'
      ? Physics.Fluid.Plate.dragArea(hx, hz)
      : Physics.Fluid.Box.dragArea(hx, hy, hz);
  return area * scale * scale;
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
  density = Physics.const.AIR_DENSITY,
): number {
  return Physics.Fluid.dragRate(density, dragArea(kind, scale), kind.mass * scale ** 3) / unit;
}

/**
 * The least air speed, m/s, that can lift a prop's plate lying flat, drawn `scale` times its
 * kind's size (Physics.Fluid.Plate.liftSpeed).
 */
export function liftSpeed(
  kind: AirShape,
  scale: number,
  density = Physics.const.AIR_DENSITY,
  gravity = Physics.const.GRAVITY,
): number {
  const area = Physics.Fluid.Plate.area(kind.halfExtents[0], kind.halfExtents[2]) * scale * scale;
  return Physics.Fluid.Plate.liftSpeed(kind.mass * scale ** 3, area, density, gravity);
}

/**
 * How a plate lying on top of a heap leaves it in the air at `air` (m/s): the seconds it takes
 * to rise clear of its own layer (`layer`, m) under Physics.Fluid.Plate.restingLift less its
 * weight, and the speed up it has then (m/s). Never, while the air does not hold its weight: the
 * one threshold a heap's top has, in any air, whatever moves it. `exposure` is how much of its
 * face the air takes hold of as it lies (curled, an edge up, half under its neighbours: about 1
 * for a flat leaf lying free).
 */
export function peel(
  kind: AirShape,
  scale: number,
  air: ReadonlyVec3,
  layer: number,
  density = Physics.const.AIR_DENSITY,
  exposure = 1,
  gravity = Physics.const.GRAVITY,
): { time: number; speed: number } {
  const area =
    Physics.Fluid.Plate.area(kind.halfExtents[0], kind.halfExtents[2]) * scale * scale * exposure;
  const mass = kind.mass * scale ** 3;
  const lift = Physics.Fluid.Plate.restingLift(area, air, density);
  // Only a lift that exceeds the weight peels the plate; one that does not, or reads as no
  // number at all, never does
  if (!(lift > mass * gravity)) return { time: Infinity, speed: 0 };
  const rise = lift / mass - gravity;
  return { time: Math.sqrt((2 * layer) / rise), speed: Math.sqrt(2 * layer * rise) };
}

/**
 * The impulse (kg world-units a second) the air at `air` gives a clump of props, a ball of
 * `radius` world units and `mass` kg moving at `velocity` over `dt`: its drag solved over the
 * step (Physics.Fluid.dragImpulse), so it never takes the ball past the air.
 */
export function ballDrag(
  out: vec3,
  radius: number,
  mass: number,
  velocity: ReadonlyVec3,
  air: ReadonlyVec3,
  unit: number,
  dt: number,
  density = Physics.const.AIR_DENSITY,
): vec3 {
  const rate =
    Physics.Fluid.dragRate(
      density,
      Physics.Fluid.Sphere.dragArea(radius / unit, CLUMP_DRAG),
      mass,
    ) / unit;
  return Physics.Fluid.dragImpulse(out, mass, velocity, air, rate, dt);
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
