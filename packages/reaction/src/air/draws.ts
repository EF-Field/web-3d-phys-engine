import type { Rules } from '../core/rules';
import { phaseEnthalpy } from '../core/substance';
import { settleAir, type Air } from './air';

// A body that takes gas out of the air (a flame's oxygen, vapour condensing on it) says how
// much, and the air hands it over from its cells as they are when it is taken: a share of what
// a cell holds, at the cell's temperature, never more than the cell has. The J that leaves with
// it is the cell's, not what a copy of the cell said it was (see `air/ties.ts` for why the
// copy may be far off).

/**
 * What a body's draw of one gas is used for where it is taken: a flame's oxygen burns in the
 * cell that gave it. As far as a cell serves the draw it gets the heat and the gases stated
 * here, and the gas keeps what it held in the cell (it is used up there, not carried off).
 */
export interface AirUse {
  // The gas drawn
  substance: number;
  // J into each of the draw's cells if the cell serves its part in full
  heat: readonly number[];
  // Per gas made: kg into each cell, and the J (absolute enthalpy) they bring, in full
  gases: ReadonlyMap<number, { mass: readonly number[]; enthalpy: readonly number[] }>;
}

/** kg of gases a body takes out of the cells it lies in over one update. */
export interface AirDraw {
  cells: readonly number[];
  // Per substance: kg out of each of `cells`
  masses: ReadonlyMap<number, readonly number[]>;
  use?: AirUse;
}

/**
 * What a body got of its draws: kg per substance and what it had asked, the J (absolute
 * enthalpy) that came with what it carried off, and how many draws this covers.
 */
export interface AirDrawn {
  masses: Map<number, number>;
  asked: Map<number, number>;
  enthalpy: number;
  draws: number;
}

/** Per cell, what the uses of a set of draws come to if every cell serves in full. */
export interface CellUses {
  // Position in `air.gases` of the gas the uses hang on; -1 when no draw has a use
  gas: number;
  // kg of that gas asked for use, of all that is asked of the cell
  used: Float64Array;
  heat: Float64Array;
  // By gas (position in `air.gases`) and cell: kg and J
  masses: Float64Array;
  enthalpy: Float64Array;
}

/** The uses of a set of draws summed per cell. All hang on one gas: what burns takes oxygen. */
export function gatherUses(air: Air, draws: Iterable<AirDraw>): CellUses {
  const { cells, gases } = air;
  const uses: CellUses = {
    gas: -1,
    used: new Float64Array(cells),
    heat: new Float64Array(cells),
    masses: new Float64Array(gases.length * cells),
    enthalpy: new Float64Array(cells),
  };
  for (const draw of draws) {
    const { use } = draw;
    if (!use) continue;
    const gas = gases.indexOf(use.substance);
    const asked = draw.masses.get(use.substance);
    if (gas < 0 || !asked) continue;
    if (uses.gas >= 0 && uses.gas !== gas) throw new Error('air: draws use more than one gas');
    uses.gas = gas;
    draw.cells.forEach((c, j) => {
      uses.used[c] += asked[j];
      uses.heat[c] += use.heat[j];
    });
    for (const [substance, made] of use.gases) {
      const k = gases.indexOf(substance);
      if (k < 0) continue;
      draw.cells.forEach((c, j) => {
        uses.masses[k * cells + c] += made.mass[j];
        uses.enthalpy[c] += made.enthalpy[j];
      });
    }
  }
  return uses;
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
    const got = drawn.get(key) ?? {
      masses: new Map<number, number>(),
      asked: new Map<number, number>(),
      enthalpy: 0,
      draws: 0,
    };
    got.draws++;
    for (const [substance, masses] of draw.masses) {
      const k = air.gases.indexOf(substance);
      if (k < 0) continue;
      let mass = got.masses.get(substance) ?? 0;
      got.asked.set(
        substance,
        masses.reduce((sum, part) => sum + part, got.asked.get(substance) ?? 0),
      );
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
  const { cells, ledger } = air;
  const uses = gatherUses(air, draws.values());
  // What each cell serves of the gas in use, before the gases the uses make are put in
  const served = new Float64Array(cells);
  air.gases.forEach((s, k) => {
    const substance = rules.substances[s];
    for (let c = 0; c < cells; c++) {
      const i = k * cells + c;
      if (!(demand[i] > 0)) continue;
      const mass = Math.min(demand[i], Math.max(0, air.masses[s * cells + c]));
      // The part taken for use stays in the cell with what it held, and what a use is not
      // served does not happen: only what was to be carried off can be missing
      const carried = k === uses.gas ? 1 - uses.used[c] / demand[i] : 1;
      ledger.unmet[s] += (demand[i] - mass) * carried;
      if (!(mass > 0)) continue;
      const enthalpy = mass * carried * phaseEnthalpy(substance, substance.gas, air.temperature[c]);
      air.masses[s * cells + c] -= mass;
      air.enthalpy[c] -= enthalpy;
      ledger.deposited[s] -= mass;
      ledger.depositedEnthalpy -= enthalpy;
      taken[i] = mass;
      heat[i] = enthalpy;
      if (k === uses.gas) served[c] = mass / demand[i];
    }
  });
  if (uses.gas >= 0) {
    for (let c = 0; c < cells; c++) {
      if (!(served[c] > 0)) continue;
      air.enthalpy[c] += (uses.heat[c] + uses.enthalpy[c]) * served[c];
      ledger.heat += uses.heat[c] * served[c];
      ledger.depositedEnthalpy += uses.enthalpy[c] * served[c];
      air.gases.forEach((s, k) => {
        const made = uses.masses[k * cells + c] * served[c];
        air.masses[s * cells + c] += made;
        ledger.deposited[s] += made;
      });
    }
  }
  settleAir(rules, air);
  return shareDrawn(air, draws, demand, taken, heat);
}
