import { KernelCall } from '@kernels/kernel';
import { gridVelocity, simplexNoise4Vector } from '@kernels/library';
import type { Block, KernelModule } from '@kernels/module';
import type { SimplexTables } from '@kernels/noise';
import { Table } from '@kernels/table';
import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Scope } from '../../../../core/spatial/Scope';
import type { Vec3 } from '../../../../types/types';
import { type AirFlowSample, airFlowDensity, FlowPeaks } from '../../airFlow';
import { type AirSource, airAt, type Eddies, FlowGusts } from '../../propAir';
import type { PropFacts } from '../facts/facts';
import { type FlowInput, flowViews } from '../protocol';

/**
 * The air a level's props move in, world units: what PropStages and PropBodies read to blow, peel
 * and fly them. Within an air wave its air is all there is, at either level.
 */
export interface PropAir {
  /**
   * The air's velocity at `point`, with `turbulence` the gusts of the eddies (`eddies`, a field
   * of noise) smaller than what the air itself resolves.
   */
  velocity(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Eddies): vec3;
  /**
   * `velocity` at many points: for each of the first `count` of `slots`, the point at that slot
   * of `positions` (three numbers a slot), into the same slot of `out`. Worked out a part of the
   * air at a time over all of them, each slot on its own.
   */
  velocities(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    turbulence: number,
    eddies: Eddies,
  ): void;
  /**
   * Whether the air may move at `speed` (world units a second) or faster anywhere, or about
   * `point`.
   */
  mayReach(speed: number, point?: Vec3 | vec3): boolean;
  /**
   * Adds to `scope` the ground under every place where the air may move at `speed` or faster:
   * all of it where that may be anywhere.
   */
  stirs(speed: number, scope: Scope): void;
  /** kg/m³ of the air at `point`. */
  density(point: Vec3 | vec3): number;
  /** `density` at many points (`velocities`), one number a slot. */
  densities(out: Float64Array, positions: Float64Array, slots: Int32Array, count: number): void;
}

// One point as a batch of its own
const ONE = new Int32Array(1);

// A batch as the kernels read it: of the flow, each slot's point from the grid's corner and the
// grid's velocity there (airFlowVelocity); of the eddies, the point and their swirl at it
const FLOW_ROWS = { point: 3, air: 3 } as const;
const EDDY_ROWS = { point: 3, swirl: 3 } as const;

/**
 * What the airs share of working a batch out: the point and the velocity of the slot at hand,
 * one point's batch, and the eddies: every part of the air adds how fast it gusts at a slot to
 * `gust`, and the noise they all swirl with is worked out once, of all slots at a time. The air the frame's actions leave on top of any air, a part at a time:
 * the winds blowing, the vortices the blades shed, and the air blades, within which their air is all there is.
 */
abstract class BatchedAir {
  protected readonly at = new Float64Array(3);
  protected readonly air = vec3.create();
  protected readonly waveAir = vec3.create();
  private readonly onePosition = new Float64Array(3);
  private readonly oneVelocity = new Float32Array(3);

  // How fast the air gusts at each slot of the batch at hand, world units a second
  protected gust = new Float64Array(0);
  private readonly eddy: KernelCall<typeof simplexNoise4Vector.layout>;
  private readonly noise: SimplexTables;
  private swirls: Table<typeof EDDY_ROWS>;
  // The slot of each row of `swirls`
  private gusty = new Int32Array(0);

  constructor(
    protected readonly facts: PropFacts,
    protected readonly kernels: KernelModule,
  ) {
    this.eddy = new KernelCall(kernels, simplexNoise4Vector);
    this.noise = facts.eddyTables(kernels);
    this.eddy.set({
      perm: this.noise.perm.address,
      grad: this.noise.grad.map((block) => block.address),
    });
    this.swirls = this.swirlsFor(1);
  }

  /**
   * Gives back what it holds of the kernels' memory, which outlives it: whoever drops an air
   * calls this, and uses it no more.
   */
  release(): void {
    this.eddy.release();
    this.swirls.release();
    this.noise.perm.release();
    for (const block of this.noise.grad) block.release();
  }

  private swirlsFor(count: number): Table<typeof EDDY_ROWS> {
    const rows = new Table(this.kernels, EDDY_ROWS, count);
    this.eddy.set({ point: rows.addresses('point'), out: rows.addresses('swirl') });
    return rows;
  }

  // Room for the gusts of a batch over `positions`
  protected reserve(positions: Float64Array): void {
    if (this.gust.length < positions.length / 3) {
      this.gust = new Float64Array(positions.length / 3);
      this.gusty = new Int32Array(positions.length / 3);
    }
  }

  // Adds to each slot of `out` the eddies' swirl, as fast as the air gusts there
  protected addSwirl(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    eddies: Eddies,
  ): void {
    const { gust, gusty } = this;
    let rows = 0;
    for (let i = 0; i < count; i++) if (gust[slots[i]] > 0) gusty[rows++] = slots[i];
    if (rows === 0) return;
    if (this.swirls.capacity < rows) {
      this.swirls.release();
      this.swirls = this.swirlsFor(rows);
    }
    const { swirls } = this;
    swirls.count = rows;
    const px = swirls.plane('point', 0);
    const py = swirls.plane('point', 1);
    const pz = swirls.plane('point', 2);
    for (let row = 0; row < rows; row++) {
      const s = gusty[row] * 3;
      px[row] = positions[s];
      py[row] = positions[s + 1];
      pz[row] = positions[s + 2];
    }
    const { frequency, phase, offsets } = eddies;
    this.eddy.set({ frequency, offset: offsets.flat(), w: phase }).run(0, swirls.rows);
    const sx = swirls.plane('swirl', 0);
    const sy = swirls.plane('swirl', 1);
    const sz = swirls.plane('swirl', 2);
    for (let row = 0; row < rows; row++) {
      const slot = gusty[row];
      out[slot * 3] += sx[row] * gust[slot];
      out[slot * 3 + 1] += sy[row] * gust[slot];
      out[slot * 3 + 2] += sz[row] * gust[slot];
    }
  }

  abstract velocities(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    turbulence: number,
    eddies: Eddies,
  ): void;

  velocity(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Eddies): vec3 {
    const position = this.onePosition;
    position[0] = point[0];
    position[1] = point[1];
    position[2] = point[2];
    this.velocities(this.oneVelocity, position, ONE, 1, turbulence, eddies);
    return vec3.copy(out, this.oneVelocity);
  }

  // Adds the vortices' air to each slot of `out`
  protected addVortices(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
  ): void {
    const { vortices } = this.facts;
    if (vortices.ribbons.length === 0) return;
    const { at, air } = this;
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      at[0] = positions[s];
      at[1] = positions[s + 1];
      at[2] = positions[s + 2];
      vec3.set(air, out[s], out[s + 1], out[s + 2]);
      vortices.addVelocity(air, at);
      out[s] = air[0];
      out[s + 1] = air[1];
      out[s + 2] = air[2];
    }
  }

  // Adds the winds' air to each slot of `out`, gusting as a wake does
  protected addWinds(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    turbulence: number,
  ): void {
    const { winds } = this.facts;
    if (winds.length === 0) return;
    const { at, air, gust } = this;
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      at[0] = positions[s];
      at[1] = positions[s + 1];
      at[2] = positions[s + 2];
      vec3.zero(air);
      let reached = false;
      for (const wind of winds) reached = Physics.Wind.addVelocity(air, wind, at) || reached;
      if (!reached) continue;
      gust[slots[i]] += vec3.length(air) * turbulence;
      out[s] += air[0];
      out[s + 1] += air[1];
      out[s + 2] += air[2];
    }
  }

  // A bound on the speed the frame's actions add to the air at `point`, world units a second:
  // what each wake whose sphere holds the point, each blast wave whose ring runs under it, the winds
  // and the vortices about it can add (an air blade's air is all there is, and is not added)
  protected stirredAt(point: Vec3 | vec3, wakes: readonly AirSource[]): number {
    const { facts } = this;
    let bound = facts.vortices.bound(point);
    for (const wake of wakes) {
      if (vec3.distance(point, wake.center) < wake.radius) bound += vec3.length(wake.velocity);
    }
    for (const wave of facts.waves) {
      const d = Math.hypot(point[0] - wave.center[0], point[2] - wave.center[2]);
      const behind = (wave.front - d) / wave.width;
      const above = Math.max(0, point[1] - wave.center[1]) / wave.depth;
      if (behind >= 0 && behind < 1 && above < 1) bound += wave.peak;
    }
    for (const wind of facts.winds) {
      const [low, high] = Physics.Wind.bounds(wind);
      const within = low.every((value, axis) => point[axis] >= value && point[axis] <= high[axis]);
      if (within) bound += Math.abs(wind.motor.speed);
    }
    return bound;
  }

  // Grows `box` to hold the ground under what the frame's actions move (stirredAt): all of it
  // while an air blade as fast as `speed` flies, whose reach has no box
  protected stirredOver(speed: number, scope: Scope, wakes: readonly AirSource[]): void {
    const { facts } = this;
    if (facts.airWaveSpeed() >= speed) {
      scope.columns(-Infinity, -Infinity, Infinity, Infinity);
      return;
    }
    for (const { center, radius } of wakes) {
      scope.columns(center[0] - radius, center[2] - radius, center[0] + radius, center[2] + radius);
    }
    for (const { center, front } of facts.waves) {
      scope.columns(center[0] - front, center[2] - front, center[0] + front, center[2] + front);
    }
    for (const wind of facts.winds) {
      const [low, high] = Physics.Wind.bounds(wind);
      scope.columns(low[0], low[2], high[0], high[2]);
    }
    facts.vortices.cover(scope);
  }

  // Leaves each slot that lies in an air blade that blade's air alone
  protected withinAirWaves(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
  ): void {
    const { facts, at, air } = this;
    if (!facts.airWaves.length) return;
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      at[0] = positions[s];
      at[1] = positions[s + 1];
      at[2] = positions[s + 2];
      if (!facts.airWaveAt(air, at)) continue;
      out[s] = air[0];
      out[s + 1] = air[1];
      out[s + 2] = air[2];
    }
  }
}

/**
 * The simple level's air: nothing but what the frame's actions stir, in still air of the
 * standard density — the wakes, each its velocity about its point (airAt), the blast waves
 * running, the winds blowing and the vortices the blades shed.
 */
export class SimpleAir extends BatchedAir implements PropAir {
  velocities(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    turbulence: number,
    eddies: Eddies,
  ): void {
    this.reserve(positions);
    const { facts, at, air, gust } = this;
    const stirred = facts.wakes.length > 0 || facts.waves.length > 0;
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      if (!stirred) {
        out[s] = out[s + 1] = out[s + 2] = 0;
        gust[slots[i]] = 0;
        continue;
      }
      at[0] = positions[s];
      at[1] = positions[s + 1];
      at[2] = positions[s + 2];
      gust[slots[i]] = airAt(air, at, facts.wakes, facts.waves) * turbulence;
      out[s] = air[0];
      out[s + 1] = air[1];
      out[s + 2] = air[2];
    }
    this.addWinds(out, positions, slots, count, turbulence);
    this.addVortices(out, positions, slots, count);
    this.addSwirl(out, positions, slots, count, eddies);
    this.withinAirWaves(out, positions, slots, count);
  }

  mayReach(speed: number, point?: Vec3 | vec3): boolean {
    const { facts } = this;
    if (point) {
      if (facts.airWaveAt(this.waveAir, point)) return vec3.length(this.waveAir) >= speed;
      return this.stirredAt(point, facts.wakes) >= speed;
    }
    if (facts.airWaveSpeed() >= speed || facts.waves.length > 0 || facts.winds.length > 0) {
      return true;
    }
    let fastest = 0;
    for (const wake of facts.wakes) fastest = Math.max(fastest, vec3.length(wake.velocity));
    return fastest + facts.vortices.bound(point) >= speed;
  }

  stirs(speed: number, scope: Scope): void {
    this.stirredOver(speed, scope, this.facts.wakes);
  }

  density(): number {
    return Physics.const.AIR_DENSITY;
  }

  densities(out: Float64Array, _positions: Float64Array, slots: Int32Array, count: number): void {
    for (let i = 0; i < count; i++) out[slots[i]] = Physics.const.AIR_DENSITY;
  }
}

/**
 * The simulated level's air: the scene's air flow (FlowInput), which the moves push and which
 * resolves its own eddies down to its cells, with the gusts of the eddies smaller (flowGust) on
 * the eddy field; on top of it what the grid cannot hold: the blast waves, whose outward rush is
 * the air compressed, which the grid's projection takes out whole, the winds, which blow out of
 * their place or into it likewise, of each wake the part finer
 * than its cells (subgridOf), and the vortices the blades shed, their cores finer than any cell
 * and carried on the flow. The wakes still take up room and the blades still hit: those
 * are contact, not air.
 */
export class SimulatedAir extends BatchedAir implements PropAir {
  private flow!: AirFlowSample;
  private subgrid: AirSource[] = [];
  private readonly peaks = new FlowPeaks();
  private readonly gusts = new FlowGusts();
  private readonly local = vec3.create();
  // The flow's faces in the kernels' memory, and the batch at hand as rows
  private readonly sample: KernelCall<typeof gridVelocity.layout>;
  private faces: { u: Block; v: Block; w: Block } | undefined;
  private rows: Table<typeof FLOW_ROWS>;

  constructor(facts: PropFacts, kernels: KernelModule) {
    super(facts, kernels);
    this.sample = new KernelCall(kernels, gridVelocity);
    this.rows = this.rowsFor(1);
  }

  override release(): void {
    super.release();
    this.sample.release();
    this.rows.release();
    this.releaseFaces();
  }

  private releaseFaces(): void {
    if (this.faces) for (const block of Object.values(this.faces)) block.release();
    this.faces = undefined;
  }

  /** Takes a call's flow in, its wakes being the facts' now. */
  renew(flow: FlowInput): void {
    this.flow = { ...flow, ...flowViews(flow.buffer, flow) };
    this.upload();
    this.peaks.renew(this.flow);
    this.gusts.renew(this.flow);
    const cell = (this.flow.cellSize * this.flow.unit) ** 3;
    this.subgrid = this.facts.wakes.map((wake) => subgridOf(wake, cell));
    this.facts.vortices.carried(this.flow.cellSize * this.flow.unit);
  }

  // The grid's flow, the gusts it does not resolve where it is, then what the grid cannot hold on
  // top of it, and last the eddies of them all
  velocities(
    out: Float32Array,
    positions: Float64Array,
    slots: Int32Array,
    count: number,
    turbulence: number,
    eddies: Eddies,
  ): void {
    this.reserve(positions);
    const { facts, flow, at, air, local, gusts, gust } = this;
    if (this.rows.capacity < count) {
      this.rows.release();
      this.rows = this.rowsFor(count);
    }
    const rows = this.rows;
    rows.count = count;
    const { origin } = flow;
    const px = rows.plane('point', 0);
    const py = rows.plane('point', 1);
    const pz = rows.plane('point', 2);
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      px[i] = positions[s] - origin[0];
      py[i] = positions[s + 1] - origin[1];
      pz[i] = positions[s + 2] - origin[2];
    }
    this.sample.run(0, rows.rows);
    const ax = rows.plane('air', 0);
    const ay = rows.plane('air', 1);
    const az = rows.plane('air', 2);
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      const s = slot * 3;
      out[s] = ax[i];
      out[s + 1] = ay[i];
      out[s + 2] = az[i];
      gust[slot] = 0;
      if (turbulence > 0) {
        at[0] = positions[s];
        at[1] = positions[s + 1];
        at[2] = positions[s + 2];
        vec3.set(air, ax[i], ay[i], az[i]);
        gust[slot] = gusts.at(at, air);
      }
    }
    if (this.subgrid.length > 0 || facts.waves.length > 0) {
      for (let i = 0; i < count; i++) {
        const s = slots[i] * 3;
        at[0] = positions[s];
        at[1] = positions[s + 1];
        at[2] = positions[s + 2];
        gust[slots[i]] += airAt(local, at, this.subgrid, facts.waves) * turbulence;
        out[s] += local[0];
        out[s + 1] += local[1];
        out[s + 2] += local[2];
      }
    }
    this.addWinds(out, positions, slots, count, turbulence);
    this.addVortices(out, positions, slots, count);
    this.addSwirl(out, positions, slots, count, eddies);
    this.withinAirWaves(out, positions, slots, count);
  }

  // The flow's faces into the kernels' memory, there for as long as the grid keeps its size, and
  // the grid as the sampling kernel reads it: world units, its corner where the rows' points are
  // measured from
  private upload(): void {
    const { kernels, flow } = this;
    const { u, v, w, unit } = flow;
    if (!this.faces || this.faces.u.bytes !== u.length * 4) {
      this.releaseFaces();
      this.faces = {
        u: kernels.take(u.length * 4),
        v: kernels.take(v.length * 4),
        w: kernels.take(w.length * 4),
      };
    }
    const faces = this.faces;
    faces.u.f32().set(u);
    faces.v.f32().set(v);
    faces.w.f32().set(w);
    this.sample.set({
      origin: [0, 0, 0],
      perCell: 1 / (flow.cellSize * unit),
      size: [flow.nx, flow.ny, flow.nz],
      scale: unit,
      beyond: [flow.wind[0] * unit, flow.wind[1] * unit, flow.wind[2] * unit],
      u: faces.u.address,
      v: faces.v.address,
      w: faces.w.address,
    });
  }

  private rowsFor(count: number): Table<typeof FLOW_ROWS> {
    const rows = new Table(this.kernels, FLOW_ROWS, count);
    this.sample.set({ point: rows.addresses('point'), out: rows.addresses('air') });
    return rows;
  }

  // The flow's only in the cell the point lies in (FlowPeaks); the wakes' finer parts, the
  // waves' and the vortices' only where they reach (stirredAt)
  mayReach(speed: number, point?: Vec3 | vec3): boolean {
    const { facts } = this;
    if (!point) return true;
    if (facts.airWaveAt(this.waveAir, point)) return vec3.length(this.waveAir) >= speed;
    return this.peaks.at(point) + this.stirredAt(point, this.subgrid) >= speed;
  }

  // Where the flow is that fast, and all of the ground where the wind beyond the grid is
  stirs(speed: number, scope: Scope): void {
    const { flow } = this;
    const { unit, wind } = flow;
    if (Math.hypot(wind[0], wind[1], wind[2]) * unit >= speed) {
      scope.columns(-Infinity, -Infinity, Infinity, Infinity);
      return;
    }
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    this.peaks.cover(speed, box);
    scope.columns(box[0], box[1], box[2], box[3]);
    this.stirredOver(speed, scope, this.subgrid);
  }

  density(point: Vec3 | vec3): number {
    return airFlowDensity(this.flow, point);
  }

  densities(out: Float64Array, positions: Float64Array, slots: Int32Array, count: number): void {
    const { flow, at } = this;
    for (let i = 0; i < count; i++) {
      const s = slots[i] * 3;
      at[0] = positions[s];
      at[1] = positions[s + 1];
      at[2] = positions[s + 2];
      out[slots[i]] = airFlowDensity(flow, at);
    }
  }
}

// A wake as the props feel it over a grid of cells `cell` world units³: the grid takes the wake's
// momentum into the cells it lies in, so of its velocity the grid shows it a cell's worth
// diluted by the cell's volume over the wake's own; the rest is too fine for the grid
function subgridOf(source: AirSource, cell: number): AirSource {
  const held = Math.min(1, ((4 / 3) * Math.PI * source.radius ** 3) / cell);
  return { ...source, velocity: vec3.scale(vec3.create(), source.velocity, 1 - held) };
}
