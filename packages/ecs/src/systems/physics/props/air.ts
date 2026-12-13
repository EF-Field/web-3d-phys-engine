import { Physics } from '@physics';
import { vec3 } from 'gl-matrix';
import type { Vec3 } from '../../../types/types';
import { type AirFlowSample, airFlowDensity, airFlowVelocity, FlowPeaks } from '../airFlow';
import { type AirSource, airAt, FlowGusts, type Turbulence } from '../propAir';
import type { PropFacts } from './facts';
import { type FlowInput, flowViews } from './protocol';

/**
 * The air a level's props move in, world units: what PropPiles and PropBodies read to blow, peel
 * and fly them. Within an air wave its air is all there is, at either level.
 */
export interface PropAir {
  /**
   * The air's velocity at `point`, with `turbulence` the gusts of the eddies (`eddies`, a field
   * of `swirl`'s scratch) smaller than what the air itself resolves.
   */
  velocity(
    out: vec3,
    point: Vec3 | vec3,
    turbulence: number,
    eddies: Turbulence,
    swirl: vec3,
  ): vec3;
  /**
   * Whether the air may move at `speed` (world units a second) or faster anywhere, or about
   * `point`.
   */
  mayReach(speed: number, point?: Vec3 | vec3): boolean;
  /** kg/m³ of the air at `point`. */
  density(point: Vec3 | vec3): number;
}

/**
 * The simple level's air: nothing but what the frame's actions stir, in still air of the
 * standard density — the wakes, each its velocity about its point (airAt), the blast waves
 * running and the vortices the blades shed.
 */
export class SimpleAir implements PropAir {
  constructor(private readonly facts: PropFacts) {}

  velocity(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Turbulence, swirl: vec3) {
    const { facts } = this;
    if (facts.airWaveAt(out, point)) return out;
    airAt(out, point as Vec3, facts.wakes, facts.waves, turbulence, eddies, swirl);
    return facts.vortices.addVelocity(out, point);
  }

  mayReach(speed: number, point?: Vec3 | vec3): boolean {
    const { facts } = this;
    if (facts.airWaveSpeed() >= speed || facts.waves.length > 0) return true;
    let fastest = 0;
    for (const wake of facts.wakes) fastest = Math.max(fastest, vec3.length(wake.velocity));
    return fastest + facts.vortices.bound(point) >= speed;
  }

  density(): number {
    return Physics.const.AIR_DENSITY;
  }
}

/**
 * The simulated level's air: the scene's air flow (FlowInput), which the moves push and which
 * resolves its own eddies down to its cells, with the gusts of the eddies smaller (flowGust) on
 * the eddy field; on top of it what the grid cannot hold: the blast waves, whose outward rush is
 * the air compressed, which the grid's projection takes out whole, of each wake the part finer
 * than its cells (subgridOf), and the vortices the blades shed, their cores finer than any cell
 * and carried on the flow. The wakes still take up room and the blades still hit: those
 * are contact, not air.
 */
export class SimulatedAir implements PropAir {
  private flow!: AirFlowSample;
  private subgrid: AirSource[] = [];
  private readonly peaks = new FlowPeaks();
  private readonly gusts = new FlowGusts();
  private readonly local = vec3.create();

  constructor(private readonly facts: PropFacts) {}

  /** Takes a call's flow in, its wakes being the facts' now. */
  renew(flow: FlowInput): void {
    this.flow = { ...flow, ...flowViews(flow.buffer, flow) };
    this.peaks.renew(this.flow);
    this.gusts.renew(this.flow);
    const cell = (this.flow.cellSize * this.flow.unit) ** 3;
    this.subgrid = this.facts.wakes.map((wake) => subgridOf(wake, cell));
    this.facts.vortices.carried(this.flow.cellSize * this.flow.unit);
    this.facts.vortices.drift(
      (out, point) => airFlowVelocity(out, this.flow, point),
      this.facts.dt,
    );
  }

  velocity(out: vec3, point: Vec3 | vec3, turbulence: number, eddies: Turbulence, swirl: vec3) {
    const { facts } = this;
    if (facts.airWaveAt(out, point)) return out;
    const local = airAt(
      this.local,
      point as Vec3,
      this.subgrid,
      facts.waves,
      turbulence,
      eddies,
      swirl,
    );
    airFlowVelocity(out, this.flow, point);
    const gust = turbulence > 0 ? this.gusts.at(point, out) : 0;
    vec3.add(out, out, local);
    facts.vortices.addVelocity(out, point);
    if (turbulence <= 0) return out;
    // The gusts the grid does not resolve, the same eddy field the wakes swirl with
    return vec3.scaleAndAdd(out, out, eddies(swirl, point), gust);
  }

  // The flow's only in the cell the point lies in (FlowPeaks), the vortices' only within their
  // reach, the wakes' and the waves' wherever they are
  mayReach(speed: number, point?: Vec3 | vec3): boolean {
    const { facts } = this;
    if (facts.airWaveSpeed() >= speed || facts.waves.length > 0) return true;
    if (!point) return true;
    let local = 0;
    for (const wake of this.subgrid) local = Math.max(local, vec3.length(wake.velocity));
    return this.peaks.at(point) + local + facts.vortices.bound(point) >= speed;
  }

  density(point: Vec3 | vec3): number {
    return airFlowDensity(this.flow, point);
  }
}

// A wake as the props feel it over a grid of cells `cell` world units³: the grid takes the wake's
// momentum into the cells it lies in, so of its velocity the grid shows it a cell's worth
// diluted by the cell's volume over the wake's own; the rest is too fine for the grid
function subgridOf(source: AirSource, cell: number): AirSource {
  const held = Math.min(1, ((4 / 3) * Math.PI * source.radius ** 3) / cell);
  return { ...source, velocity: vec3.scale(vec3.create(), source.velocity, 1 - held) };
}
