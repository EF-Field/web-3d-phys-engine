import type { Surface } from './surface';

/**
 * How a body and the surface under it would exchange, as data: the interface only, nothing
 * here is wired into the body step or the surface step.
 *
 * The body side already keeps what it sheds (`Body.effluent.liquid`) and takes liquid by
 * wetting and heat by contact; the surface side is `pourOnto` and the fields of `Surface`. A
 * coupling step between the two would, for each body resting on the grid: find its footprint;
 * hand its runoff to the cells under it; read those cells back as one contact; let the body's
 * own laws (wetting towards equal saturation, conduction through a contact) decide what
 * crosses; and book the result on the cells. Both directions go through quantities that are
 * conserved on either side, so the two ledgers stay closed.
 */

/** The cells a body stands on, and how its contact area divides among them. */
export interface Footprint {
  // Cell indices of the surface's grid
  cells: Int32Array;
  // Share of the contact area on each cell; they sum to 1
  shares: Float64Array;
  // m² of the body that touch the surface
  area: number;
}

/**
 * Liquid a body let go of, on its way to the cells under it: a share of the body's
 * `effluent.liquid` of the surface's substance and of the enthalpy that left with it. Each
 * cell of the footprint receives `mass · share` and `enthalpy · share`.
 */
export interface Runoff {
  // kg
  mass: number;
  // J
  enthalpy: number;
}

/**
 * What the cells of a footprint present to the body standing on them, gathered into one
 * contact: the surface seen as a carrier the body touches. A dry footprint has no layer
 * temperature (NaN) and offers the ground alone.
 */
export interface SurfaceContact {
  // K, of the layer under the footprint (mass-weighted), and of the ground under it
  temperature: number;
  groundTemperature: number;
  // kg of liquid under the footprint the body could take up
  liquid: number;
  // m, depth of that liquid: what the body stands in
  depth: number;
  // Share of the footprint the layer covers
  coverage: number;
  // W/K from the body's contact face into the layer, and into the bare ground beside it
  conductance: number;
  groundConductance: number;
}

/**
 * What crossed between a body and its footprint in a step, positive into the body. The body
 * books it in its own ledger; the surface takes the opposite from the cells, by share.
 */
export interface SurfaceTransfer {
  // kg of liquid the body soaked up, and the J it carried (the liquid's enthalpy in the cells)
  liquid: number;
  liquidEnthalpy: number;
  // J conducted from the layer, and from the bare ground
  heat: number;
  groundHeat: number;
}

/**
 * The surface's side of the coupling. `deposit` and `withdraw` are the only writers of the
 * cells; `sample` reads the settled state and changes nothing.
 */
export interface SurfaceCoupling {
  // The cells under a body's contact face
  footprint(surface: Surface, centre: { x: number; y: number }, area: number): Footprint;
  deposit(surface: Surface, footprint: Footprint, runoff: Runoff): void;
  sample(surface: Surface, footprint: Footprint): SurfaceContact;
  // Take `transfer` out of the cells; it must not ask for more liquid than `sample` offered
  withdraw(surface: Surface, footprint: Footprint, transfer: SurfaceTransfer): void;
}
