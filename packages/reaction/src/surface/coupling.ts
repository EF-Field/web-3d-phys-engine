import { createBody, equilibrate, measure, type Body } from '../core/body';
import { conduct, wick } from '../core/contact';
import type { GasVolume } from '../core/gas';
import type { Box } from '../core/geometry';
import type { Rules } from '../core/rules';
import { settle } from '../core/step';
import type { Surface } from './surface';

// How a body and the ground's layer act on each other. Liquid a body sheds lands on the cells
// under it; a body standing in the layer touches the part of it under its footprint, and that
// part is handed to the body's own contact laws as a body of standing liquid: what conducts
// and what soaks in is decided by the same code as between two bodies, and the layer's part
// goes back to its cells with what it gained and lost.

/** Where a surface's grid lies: the corner of cell 0 (m; x and z in the plane, y the ground). */
export type SurfaceOrigin = readonly [number, number, number];

/** The cells under a body, and the m² of each that the body covers. */
export interface Footprint {
  cells: number[];
  areas: number[];
  // m², the sum of `areas`: the part of the body's underside that is over the grid
  area: number;
}

/** The cells under a box's underside. Grid x runs along world x, grid y along world z. */
export function footprint(surface: Surface, origin: SurfaceOrigin, box: Box): Footprint {
  const { width, height, cellSize } = surface.grid;
  const x0 = box.center[0] - box.size[0] / 2 - origin[0];
  const x1 = x0 + box.size[0];
  const z0 = box.center[2] - box.size[2] / 2 - origin[2];
  const z1 = z0 + box.size[2];
  const found: Footprint = { cells: [], areas: [], area: 0 };
  const firstX = Math.max(0, Math.floor(x0 / cellSize));
  const lastX = Math.min(width - 1, Math.floor(x1 / cellSize));
  const firstZ = Math.max(0, Math.floor(z0 / cellSize));
  const lastZ = Math.min(height - 1, Math.floor(z1 / cellSize));
  for (let z = firstZ; z <= lastZ; z++) {
    const deep = Math.min(z1, (z + 1) * cellSize) - Math.max(z0, z * cellSize);
    if (!(deep > 0)) continue;
    for (let x = firstX; x <= lastX; x++) {
      const wide = Math.min(x1, (x + 1) * cellSize) - Math.max(x0, x * cellSize);
      if (!(wide > 0)) continue;
      found.cells.push(x + z * width);
      found.areas.push(wide * deep);
      found.area += wide * deep;
    }
  }
  return found;
}

/**
 * The liquid a body shed, of the layer's substance, falls on the cells under it, with the
 * enthalpy it left with. Returns the kg that landed. Liquids of other substances stay in the
 * body's effluent, and so does everything when the body is not over the grid.
 */
export function shedOnto(surface: Surface, under: Footprint, body: Body): number {
  const { effluent } = body;
  const index = surface.substance.index;
  const mass = effluent.liquid[index];
  if (!(mass > 0) || !(under.area > 0)) return 0;
  let shed = 0;
  for (let i = 0; i < effluent.liquid.length; i++) shed += effluent.liquid[i];
  const enthalpy = effluent.liquidEnthalpy * (mass / shed);
  for (let i = 0; i < under.cells.length; i++) {
    const share = under.areas[i] / under.area;
    surface.mass[under.cells[i]] += mass * share;
    surface.enthalpy[under.cells[i]] += enthalpy * share;
  }
  surface.ledger.inflow += enthalpy;
  surface.ledger.massIn += mass;
  effluent.liquid[index] = 0;
  effluent.liquidEnthalpy -= enthalpy;
  return mass;
}

/** What crossed between a body and the layer it stands in, positive into the body. */
export interface SurfaceTransfer {
  // J conducted
  heat: number;
  // kg of liquid soaked up
  liquid: number;
}

/**
 * A body resting `lift` m above the ground exchanges with the layer under it for `dt` seconds:
 * heat by conduction through the wetted part of its surface, liquid by wetting. The layer's
 * part under the footprint stands in for the whole of the layer the body touches, so the body
 * cannot take more than is under it in one call; flow brings more for the next.
 */
export function standIn(
  rules: Rules,
  surface: Surface,
  under: Footprint,
  body: Body,
  box: Box,
  lift: number,
  dt: number,
): SurfaceTransfer {
  const none = { heat: 0, liquid: 0 };
  if (!(body.mass > 0) || !(under.area > 0)) return none;
  const cellArea = surface.grid.cellSize ** 2;
  const index = surface.substance.index;
  let mass = 0;
  let enthalpy = 0;
  const taken: number[] = [];
  const held: number[] = [];
  for (let i = 0; i < under.cells.length; i++) {
    const share = under.areas[i] / cellArea;
    taken.push(share * surface.mass[under.cells[i]]);
    held.push(share * surface.enthalpy[under.cells[i]]);
    mass += taken[i];
    enthalpy += held[i];
  }
  if (!(mass > rules.content.traceMass)) return none;
  const density = surface.substance.def.mechanics.density;
  const depth = mass / (density.liquid ?? density.solid ?? 1000) / under.area;
  if (!(depth > lift)) return none;

  // The layer's part as a body of standing liquid, as deep as it lies
  const pool = createBody(rules, {
    parts: [{ substance: surface.substance.id, mass }],
    temperature: 273.15,
    thickness: depth,
    basin: true,
  });
  pool.enthalpy = enthalpy;
  equilibrate(rules, pool);
  measure(rules, pool);

  // Wetted: the underside over the layer's patches, and the sides as far up as it reaches
  const patches = Math.min(1, depth / rules.content.filmThickness);
  const reach = Math.min(depth - lift, box.size[1]);
  const wetted = under.area * patches + 2 * (box.size[0] + box.size[2]) * reach;
  const contact = {
    share: Math.min(1, wetted / Math.min(body.area, pool.area)),
    conductance: Infinity,
  };
  const heat = conduct(rules, body, pool, contact, dt);
  const liquid = wick(rules, body, pool, contact, dt);

  // The pool goes back to its cells as the one mixture it stood in for, each by the mass it
  // gave. Handing back the changes instead would take the pool's liquid, at the liquid's
  // enthalpy, out of a cell that gave ice
  const massChange = pool.masses[index] - mass;
  const enthalpyChange = pool.enthalpy - enthalpy;
  for (let i = 0; i < under.cells.length; i++) {
    const share = taken[i] / mass;
    surface.mass[under.cells[i]] += massChange * share;
    surface.enthalpy[under.cells[i]] += pool.enthalpy * share - held[i];
  }
  surface.ledger.contact += enthalpyChange;
  surface.ledger.massOut -= massChange;
  return { heat, liquid };
}

/**
 * A body lying on the ground (`lift` within the rules' contact reach) conducts to the slab
 * under the dry part of its footprint for `dt` seconds; returns the J that went into the body.
 * Three resistances in series: the body's own from its bulk to its underside, the joint
 * (`gap` m of air, the rules' joint when unset) and half the slab. The two relax toward a
 * common temperature, and the step is that relaxation's exact solution.
 */
export function restOn(
  rules: Rules,
  surface: Surface,
  under: Footprint,
  body: Body,
  lift: number,
  dt: number,
  gap = rules.content.contact.gap,
): number {
  const { contact, filmThickness } = rules.content;
  if (!(body.mass > 0) || !(under.area > 0) || lift > contact.reach) return 0;
  if (!(body.conductivity > 0)) return 0;
  const { ground } = surface;
  const cellArea = surface.grid.cellSize ** 2;
  const density = surface.substance.def.mechanics.density.liquid ?? 1000;
  // Where the layer lies, it is the layer the body touches
  let dry = 0;
  let capacity = 0;
  let heatHeld = 0;
  const shares: number[] = [];
  for (let i = 0; i < under.cells.length; i++) {
    const cell = under.cells[i];
    const depth = surface.mass[cell] / density / cellArea;
    const bare = under.areas[i] * (1 - Math.min(1, depth / filmThickness));
    shares.push(bare);
    dry += bare;
    capacity += (bare / cellArea) * ground.capacity;
    heatHeld += (bare / cellArea) * surface.groundHeat[cell];
  }
  if (!(dry > 0)) return 0;
  const resistance =
    body.volume / body.area / body.conductivity +
    gap / contact.air +
    ground.depth / 2 / ground.conductivity;
  const conductance = dry / resistance;
  const stiffness = 1 / body.heatCapacity + 1 / capacity;
  const difference = heatHeld / capacity - body.temperature;
  const heat = (difference / stiffness) * -Math.expm1(-conductance * stiffness * dt);
  body.enthalpy += heat;
  body.ledger.conduction += heat;
  body.flows.conduction += heat / dt;
  for (let i = 0; i < under.cells.length; i++) {
    surface.groundHeat[under.cells[i]] -= heat * (shares[i] / dry);
  }
  surface.ledger.contact -= heat;
  settle(rules, body);
  return heat;
}

/**
 * Settle the layer's account with the air over it: a finite gas receives the heat and the
 * vapour the layer gave and gives up what condensed; the open air is a reservoir, and what it
 * was given is gone. Returns the kg of vapour the air gained.
 */
export function settleWithAir(surface: Surface, gas: GasVolume | undefined): number {
  const { exchange } = surface;
  const gained = exchange.vapor - exchange.intake;
  if (gas) {
    const index = surface.substance.index;
    gas.masses[index] = Math.max(0, gas.masses[index] + gained);
    gas.enthalpy += exchange.vaporEnthalpy + exchange.heat - exchange.intakeEnthalpy;
  }
  exchange.heat = 0;
  exchange.vapor = 0;
  exchange.vaporEnthalpy = 0;
  exchange.intake = 0;
  exchange.intakeEnthalpy = 0;
  return gained;
}
