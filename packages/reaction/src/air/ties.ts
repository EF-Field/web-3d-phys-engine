import type { Air } from './air';

// A cell exchanges heat with the bodies in it faster than any delay between where the cell's
// state is current (the GPU, for an air it steps) and where the bodies are stepped can follow:
// a 3.5 cm cell holds 0.05 J/K, a leaf in it settles with it in half a second. So the bodies do
// not hand the air joules worked out against a copy of it; they hand it the law, and the air
// solves it with its cells as they are, every step, and says afterwards what each body got.

/** A body's convective tie to the cells it lies in. */
export interface AirTie {
  // Cell indices, and the W/K into each: h·A of the exposed surface, split over the cells
  cells: readonly number[];
  conductances: readonly number[];
  // K of the body's surface, held while the air steps: the body changes far more slowly
  temperature: number;
}

/** The ties of a set of bodies summed per cell: ΣG (W/K) and ΣG·T (W). */
export interface CellTies {
  conductance: Float64Array;
  weighted: Float64Array;
}

/** What the ties moved, summed per cell: J into the cell, and ∫T dt (K·s). */
export interface TieSums {
  heat: Float64Array;
  integral: Float64Array;
  // s the sums cover
  span: number;
}

export function gatherTies(air: Air, ties: Iterable<AirTie>): CellTies {
  const conductance = new Float64Array(air.cells);
  const weighted = new Float64Array(air.cells);
  for (const tie of ties) {
    tie.cells.forEach((c, k) => {
      conductance[c] += tie.conductances[k];
      weighted[c] += tie.conductances[k] * tie.temperature;
    });
  }
  return { conductance, weighted };
}

export function createTieSums(air: Air): TieSums {
  return { heat: new Float64Array(air.cells), integral: new Float64Array(air.cells), span: 0 };
}

/** (1 − e^(−x)) and (1 − e^(−x))/x, kept accurate where x is small. */
export function relaxation(x: number): [number, number] {
  if (x < 1e-6) return [x * (1 - x / 2), 1 - x / 2];
  const settled = -Math.expm1(-x);
  return [settled, settled / x];
}

/**
 * The cells' exchange with the bodies tied to them over `dt`: each cell relaxes exactly toward
 * the conductance-weighted temperature of its bodies at the rate its heat capacity allows,
 * never past it. The heat goes into the cells' enthalpy, booked as heat the bodies gave, and is
 * summed, with ∫T dt, into `sums`.
 */
export function relaxTies(air: Air, ties: CellTies, dt: number, sums: TieSums): void {
  for (let c = 0; c < air.cells; c++) {
    const conductance = ties.conductance[c];
    const capacity = air.heatCapacity[c];
    const temperature = air.temperature[c];
    if (!(conductance > 0) || !(capacity > 0) || !Number.isFinite(temperature)) {
      if (Number.isFinite(temperature)) sums.integral[c] += temperature * dt;
      continue;
    }
    const target = ties.weighted[c] / conductance;
    const [settled, mean] = relaxation((conductance * dt) / capacity);
    const heat = capacity * (target - temperature) * settled;
    air.enthalpy[c] += heat;
    air.ledger.heat += heat;
    sums.heat[c] += heat;
    sums.integral[c] += (target + (temperature - target) * mean) * dt;
  }
  sums.span += dt;
}

/**
 * J into each body from what its ties moved: Σ over its cells of G·(T_body·t − ∫T dt). With
 * the ties held over the sums' span that is exactly what the cells gave; where they changed
 * within it, each cell's remainder is shared among its bodies by conductance, so the bodies
 * get together exactly what the cells gave.
 */
export function tieExchange<K>(
  ties: ReadonlyMap<K, AirTie>,
  sums: TieSums,
  cells: number,
): Map<K, number> {
  const exchanged = new Map<K, number>();
  const given = new Float64Array(cells);
  const conductance = new Float64Array(cells);
  for (const [key, tie] of ties) {
    let heat = 0;
    tie.cells.forEach((c, k) => {
      const part = tie.conductances[k] * (tie.temperature * sums.span - sums.integral[c]);
      heat -= part;
      given[c] += part;
      conductance[c] += tie.conductances[k];
    });
    exchanged.set(key, heat);
  }
  for (const [key, tie] of ties) {
    let heat = exchanged.get(key)!;
    tie.cells.forEach((c, k) => {
      if (!(conductance[c] > 0)) return;
      const remainder = sums.heat[c] - given[c];
      heat -= (remainder * tie.conductances[k]) / conductance[c];
    });
    exchanged.set(key, heat);
  }
  return exchanged;
}
