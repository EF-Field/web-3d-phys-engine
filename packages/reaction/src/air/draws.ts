import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { settleAir, type Air } from './air';

// A body that takes gas out of the air (a flame's oxygen, vapour condensing on it) says how
// much, and the air hands it over from its cells as they are when it is taken: a share of what
// a cell holds, at the cell's temperature, never more than the cell has. The J that leaves with
// it is the cell's, not what a copy of the cell said it was (see `air/ties.ts` for why the
// copy may be far off).

/** kg of gases a body takes out of the cells it lies in over one update. */
export interface AirDraw {
  cells: readonly number[];
  // Per substance: kg out of each of `cells`
  masses: ReadonlyMap<number, readonly number[]>;
}

/** What a body got of its draws: kg per substance, and J (absolute enthalpy) with them. */
export interface AirDrawn {
  masses: Map<number, number>;
  enthalpy: number;
}

/** The draws of a set of bodies summed per gas (position in `air.gases`) and cell. */
export function gatherDraws(air: Air, draws: Iterable<AirDraw>): Float64Array {
  const demand = new Float64Array(air.gases.length * air.cells);
  for (const draw of draws) {
    for (const [substance, masses] of draw.masses) {
      const k = air.gases.indexOf(substance);
      if (k < 0) continue;
      draw.cells.forEach((c, j) => {
        demand[k * air.cells + c] += masses[j];
      });
    }
  }
  return demand;
}

/**
 * Each body's share of what was taken: per gas and cell, its part of the demand of the cell.
 * `taken` / `heat` are kg and J (absolute) taken per gas and cell, `demand` what was asked.
 */
export function shareDrawn<K>(
  air: Air,
  draws: Iterable<[K, AirDraw]>,
  demand: Float64Array,
  taken: ArrayLike<number>,
  heat: ArrayLike<number>,
): Map<K, AirDrawn> {
  const drawn = new Map<K, AirDrawn>();
  for (const [key, draw] of draws) {
    const got = drawn.get(key) ?? { masses: new Map<number, number>(), enthalpy: 0 };
    for (const [substance, masses] of draw.masses) {
      const k = air.gases.indexOf(substance);
      if (k < 0) continue;
      let mass = got.masses.get(substance) ?? 0;
      draw.cells.forEach((c, j) => {
        const s = k * air.cells + c;
        if (!(demand[s] > 0)) return;
        const share = masses[j] / demand[s];
        mass += taken[s] * share;
        got.enthalpy += heat[s] * share;
      });
      got.masses.set(substance, mass);
    }
    drawn.set(key, got);
  }
  return drawn;
}

/** Take what the bodies draw out of the air now, as its cells are, and say what each got. */
export function drawFromAir<K>(
  rules: Rules,
  air: Air,
  draws: ReadonlyMap<K, AirDraw>,
): Map<K, AirDrawn> {
  if (draws.size === 0) return new Map();
  settleAir(rules, air);
  const demand = gatherDraws(air, draws.values());
  const taken = new Float64Array(demand.length);
  const heat = new Float64Array(demand.length);
  const { cells } = air;
  air.gases.forEach((s, k) => {
    const substance = rules.substances[s];
    for (let c = 0; c < cells; c++) {
      const i = k * cells + c;
      if (!(demand[i] > 0)) continue;
      const mass = Math.min(demand[i], Math.max(0, air.masses[s * cells + c]));
      air.ledger.unmet[s] += demand[i] - mass;
      if (!(mass > 0)) continue;
      const enthalpy = mass * phaseEnthalpy(substance, substance.gas, air.temperature[c]);
      air.masses[s * cells + c] -= mass;
      air.enthalpy[c] -= enthalpy;
      air.ledger.deposited[s] -= mass;
      air.ledger.depositedEnthalpy -= enthalpy;
      taken[i] = mass;
      heat[i] = enthalpy;
    }
  });
  settleAir(rules, air);
  return shareDrawn(air, draws, demand, taken, heat);
}
