import { Physics } from '@physics';
import { quat, vec3, type ReadonlyQuat, type ReadonlyVec3 } from 'gl-matrix';
import type { RigidPropKind } from '../../components/physics/RigidPropsComponent';
import { type AirFlowSample, airFlowVelocity } from './airFlow';

/** What the air acts on: a prop kind's size, weight and shape. */
export type AirShape = Pick<RigidPropKind, 'halfExtents' | 'mass' | 'air'>;

// A clump of loose props is rough and porous: it takes a cube's drag, not a smooth ball's
const CLUMP_DRAG = Physics.Fluid.Box.DRAG;

/** Moving air around a point: at `velocity` at the center, fading out to `radius`. */
export interface AirSource {
  center: vec3;
  radius: number;
  velocity: vec3;
}

/**
 * A blast's air (a wave through the air, WaveComponent): a ring running out along the ground
 * from `center`, its front `front` from it. Behind the front the air flows away from the center
 * along the ground, at `peak` right at the front and dying away to still air `width` behind it
 * (the pressure pulse of a blast wave: a sharp rise, then a fall). A blow down onto the ground
 * turns its air out along it, a wall jet: the flow keeps to a layer `depth` deep, fastest at the
 * ground and still at the layer's top, and never turns up.
 */
export interface BlastWave {
  center: vec3;
  front: number;
  width: number;
  peak: number;
  depth: number;
}

/** A vector field of zero mean, about unit size, that varies smoothly over space and time. */
export type Turbulence = (out: vec3, point: ReadonlyVec3) => vec3;

type Offset = readonly [number, number, number];

/**
 * A turbulent field that is noise of a known make, so that it can be worked out a point at a
 * time (`at`) or for many points at once by whoever holds the noise's tables: component k is
 * the noise at the point times `frequency` plus `offsets[k]`, at `phase` in its fourth
 * dimension.
 */
export interface Eddies {
  at: Turbulence;
  frequency: number;
  phase: number;
  offsets: readonly [Offset, Offset, Offset];
}

/**
 * The air's velocity at `point`, world units a second: each source's velocity weighted by how
 * near its center the point is (smoothstep from the center out to its radius), plus a
 * turbulent part `turbulence` times as large as each source's speed — the wake of a moving body
 * swirls, which is what tips a leaf lying flat in a flow along the ground. Each blast wave
 * adds its outward flow along the ground where its ring is.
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
    const dx = point[0] - wave.center[0];
    const dz = point[2] - wave.center[2];
    const d = Math.hypot(dx, dz);
    const behind = (wave.front - d) / wave.width;
    const above = Math.max(0, point[1] - wave.center[1]) / wave.depth;
    if (behind < 0 || behind >= 1 || above >= 1 || d === 0) continue;
    const speed = wave.peak * (1 - behind) * (1 - above);
    out[0] += (dx / d) * speed;
    out[2] += (dz / d) * speed;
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
function dragArea(kind: AirShape, scale: number, tumbling = false): number {
  const [hx, hy, hz] = kind.halfExtents;
  const area =
    kind.air !== 'plate'
      ? Physics.Fluid.Box.dragArea(hx, hy, hz)
      : tumbling
        ? Physics.Fluid.Plate.tumblingDragArea(hx, hz)
        : Physics.Fluid.Plate.dragArea(hx, hz);
  return area * scale * scale;
}

/**
 * The drag rate of a prop flying whose orientation is not followed (those flying without bodies),
 * per world unit: ½·ρ·C_d·A / m of aeroForce's law at full drag, for the prop drawn `scale`
 * times its kind's size (its area goes as scale², its mass as scale³). A flying plate is
 * broadside to its relative flow, which is also why its fall in still air is a leaf's, slow:
 * √(g / rate). One a blow has thrown is `tumbling` until the air has slowed it: it meets the
 * flow every way in turn, at a plate's mean drag over them.
 */
export function flightDrag(
  kind: AirShape,
  scale: number,
  unit: number,
  density = Physics.const.AIR_DENSITY,
  tumbling = false,
): number {
  const area = dragArea(kind, scale, tumbling);
  return Physics.Fluid.dragRate(density, area, kind.mass * scale ** 3) / unit;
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
  const strain = flowStrain(field, point, scratch);
  return gustOf(field, point, strain, airFlowVelocity(scratch[1], field, point));
}

// |S| of the flow of `field` at `point`, a second⁻¹: central differences of its velocity half a
// cell either way along each axis
function flowStrain(field: AirFlowSample, point: ArrayLike<number>, scratch: vec3[]): number {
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
  return Math.sqrt(strain);
}

// flowGust from the strain at `point` and the flow's velocity there
function gustOf(
  field: AirFlowSample,
  point: ArrayLike<number>,
  strain: number,
  velocity: ArrayLike<number>,
): number {
  const h = field.cellSize * field.unit;
  let rate = strain;
  if (point[1] - field.origin[1] < h) {
    rate = Math.max(rate, Math.hypot(velocity[0], velocity[2]) / (h / 2));
  }
  return Physics.const.VON_KARMAN * (h / 2) * rate;
}

/**
 * flowGust for many points in one state of a flow: the strain is the flow's over a cell, so it is
 * worked out once at each cell's center, the first time a point near it asks, and interpolated
 * between the centers; the floor's shear is the point's own. `renew` takes the flow's next state.
 */
export class FlowGusts {
  private field: AirFlowSample | undefined;
  private strain = new Float32Array(0);
  private known = new Uint8Array(0);
  private readonly gradient = new Float64Array(9);

  renew(field: AirFlowSample): void {
    this.field = field;
    const cells = field.nx * field.ny * field.nz;
    if (this.strain.length !== cells) {
      this.strain = new Float32Array(cells);
      this.known = new Uint8Array(cells);
    } else {
      this.known.fill(0);
    }
  }

  /** The gusts at `point`, where the flow moves at `velocity` (airFlowVelocity there). */
  at(point: ArrayLike<number>, velocity: ArrayLike<number>): number {
    const field = this.field!;
    const { origin, nx, ny, nz } = field;
    const h = field.cellSize * field.unit;
    const x = (point[0] - origin[0]) / h;
    const y = (point[1] - origin[1]) / h;
    const z = (point[2] - origin[2]) / h;
    const inside = x >= 0 && y >= 0 && z >= 0 && x <= nx && y <= ny && z <= nz;
    return gustOf(field, point, inside ? this.interpolate(x - 0.5, y - 0.5, z - 0.5) : 0, velocity);
  }

  // The strain at (x, y, z) in the cells' centers' index space, clamped to them
  private interpolate(x: number, y: number, z: number): number {
    const { nx, ny, nz } = this.field!;
    x = Math.min(Math.max(x, 0), nx - 1);
    y = Math.min(Math.max(y, 0), ny - 1);
    z = Math.min(Math.max(z, 0), nz - 1);
    const x0 = Math.min(Math.floor(x), Math.max(nx - 2, 0));
    const y0 = Math.min(Math.floor(y), Math.max(ny - 2, 0));
    const z0 = Math.min(Math.floor(z), Math.max(nz - 2, 0));
    const x1 = Math.min(x0 + 1, nx - 1);
    const y1 = Math.min(y0 + 1, ny - 1);
    const z1 = Math.min(z0 + 1, nz - 1);
    const fx = x - x0;
    const fy = y - y0;
    const fz = z - z0;
    const c000 = this.cell(x0, y0, z0);
    const c010 = this.cell(x0, y1, z0);
    const c001 = this.cell(x0, y0, z1);
    const c011 = this.cell(x0, y1, z1);
    const a = c000 + (this.cell(x1, y0, z0) - c000) * fx;
    const b = c010 + (this.cell(x1, y1, z0) - c010) * fx;
    const c = c001 + (this.cell(x1, y0, z1) - c001) * fx;
    const d = c011 + (this.cell(x1, y1, z1) - c011) * fx;
    const near = a + (b - a) * fy;
    return near + (c + (d - c) * fy - near) * fz;
  }

  // The strain at the center of cell (i, j, k): the flow's gradient there from its faces, each
  // component's along its own axis across the cell, along the others between the centers either
  // side (a cell's own at the grid's edge) — what central differences of the interpolated
  // velocity half a cell either way give (flowStrain), without interpolating
  private cell(i: number, j: number, k: number): number {
    const field = this.field!;
    const index = i + field.nx * (j + field.ny * k);
    return this.known[index] ? this.strain[index] : this.work(i, j, k, index);
  }

  private work(i: number, j: number, k: number, index: number): number {
    const field = this.field!;
    const { nx, ny, nz, u, v, w } = field;
    const g = this.gradient;
    const at = [i, j, k];
    const sizes = [nx, ny, nz];
    const center = (axis: number, x: number, y: number, z: number) => {
      if (axis === 0) {
        const f = x + (nx + 1) * (y + ny * z);
        return (u[f] + u[f + 1]) / 2;
      }
      if (axis === 1) {
        const f = x + nx * (y + (ny + 1) * z);
        return (v[f] + v[f + nx]) / 2;
      }
      const f = x + nx * (y + ny * z);
      return (w[f] + w[f + nx * ny]) / 2;
    };
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        if (a === b) {
          const near = [i, j, k];
          near[a]++;
          const face = (n: number[]) =>
            a === 0
              ? u[n[0] + (nx + 1) * (n[1] + ny * n[2])]
              : a === 1
                ? v[n[0] + nx * (n[1] + (ny + 1) * n[2])]
                : w[n[0] + nx * (n[1] + ny * n[2])];
          g[3 * a + b] = (face(near) - face(at)) / field.cellSize;
          continue;
        }
        const low = Math.max(at[b] - 1, 0);
        const high = Math.min(at[b] + 1, sizes[b] - 1);
        if (high === low) {
          g[3 * a + b] = 0;
          continue;
        }
        const p = [i, j, k];
        const q = [i, j, k];
        p[b] = high;
        q[b] = low;
        g[3 * a + b] =
          (center(a, p[0], p[1], p[2]) - center(a, q[0], q[1], q[2])) /
          ((high - low) * field.cellSize);
      }
    }
    let strain = 0;
    for (let a = 0; a < 3; a++) {
      for (let b = 0; b < 3; b++) {
        const e = 0.5 * (g[3 * a + b] + g[3 * b + a]);
        strain += 2 * e * e;
      }
    }
    this.strain[index] = Math.sqrt(strain);
    this.known[index] = 1;
    return this.strain[index];
  }
}

/** The rotation of a rapier body as gl-matrix's. */
export function quatOf(out: quat, r: { x: number; y: number; z: number; w: number }): quat {
  return quat.set(out, r.x, r.y, r.z, r.w);
}
