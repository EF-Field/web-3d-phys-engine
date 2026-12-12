import type { Rules } from '../core/rules';
import { phaseEnthalpy, stableEnthalpy, type Substance } from '../core/substance';
import { cellCount, type Grid } from '../solver/grid';
import { createPipeFlow, type PipeFlow, type PipeParams } from '../solver/pipes';

/** J and kg that crossed the surface's boundary since creation; positive into the surface. */
export interface SurfaceLedger {
  convection: number;
  radiation: number;
  // Enthalpy of the vapour that condensed, less that of the vapour that left
  phaseExchange: number;
  // Enthalpy of the liquid poured on
  inflow: number;
  // From the bodies standing in the layer: heat conducted, less the enthalpy of the liquid
  // they soaked up
  contact: number;
  // Current through the layer and the ground
  electric: number;
  massIn: number;
  massOut: number;
  // J the layer took from the ground under it: inside the surface, not across its boundary
  ground: number;
}

/**
 * What the layer and the medium passed each other, not yet settled with a medium that keeps
 * books of its own: J of heat the medium received, kg of vapour it received and gave, and the
 * enthalpy that went with them. Whoever owns the medium takes these and zeroes them.
 */
export interface SurfaceExchange {
  heat: number;
  vapor: number;
  vaporEnthalpy: number;
  intake: number;
  intakeEnthalpy: number;
}

/**
 * A ground surface as a carrier: on every cell of a grid a layer of one substance (water) with
 * a mass and an enthalpy, lying on a slab of ground that holds heat. The layer's temperature
 * and its split into solid and liquid follow from the two by the substance's enthalpy curve,
 * as they do for a body; the liquid flows, the solid stays where it froze.
 */
export interface Surface {
  readonly grid: Grid;
  readonly substance: Substance;
  // m, height of the ground per cell
  readonly terrain: Float64Array;
  readonly ground: {
    readonly substance: Substance;
    // m
    readonly depth: number;
    // J/K of one cell's slab
    readonly capacity: number;
    // W/(m·K)
    readonly conductivity: number;
  };
  readonly flowParams: PipeParams;

  // Conserved, per cell: kg and J of the layer, J of the ground slab
  mass: Float64Array;
  enthalpy: Float64Array;
  groundHeat: Float64Array;

  // Derived by `settleSurface`, never written by anything else.
  // K; NaN on a cell that holds nothing: no matter, no temperature
  temperature: Float64Array;
  // kg
  liquid: Float64Array;
  solid: Float64Array;
  // J/K; infinite while the cell is part-way through a transition
  heatCapacity: Float64Array;
  // Share of the cell the layer covers: a layer thinner than the film a surface holds lies in
  // patches of that thickness
  coverage: Float64Array;
  // K
  groundTemperature: Float64Array;

  flow: PipeFlow;
  ledger: SurfaceLedger;
  exchange: SurfaceExchange;
  // Fields the step works in
  scratch: Float64Array[];
}

export interface SurfaceProps {
  grid: Grid;
  // The substance of the layer: it needs a liquid phase
  substance: string;
  // m per cell; flat when absent
  terrain?: Float64Array;
  // The slab under the layer: a substance (taken in its first phase), its thickness (m) and
  // the temperature (K) it starts at
  ground: { substance: string; depth: number; temperature: number };
  flow: PipeParams;
}

// m: one layer of molecules. What lies thinner over a cell is no layer.
const MONOLAYER = 3e-10;

/**
 * kg: the least a cell holds as a layer. The front of a spreading film thins without end, and
 * a layer of a few molecules has no temperature a 32-bit float can divide out of it.
 */
export function leastLayer(surface: Surface): number {
  const { substance, grid } = surface;
  return substance.def.mechanics.density.liquid! * grid.cellSize ** 2 * MONOLAYER;
}

const SCRATCH_FIELDS = 8;

export function createSurface(rules: Rules, props: SurfaceProps): Surface {
  const { grid } = props;
  const count = cellCount(grid);
  const substance = rules.substance(props.substance);
  if (substance.liquid < 0) throw new Error(`surface: ${substance.id} has no liquid phase`);
  if (props.terrain && props.terrain.length !== count) {
    throw new Error(`surface: terrain of ${props.terrain.length} cells on a grid of ${count}`);
  }
  const ground = rules.substance(props.ground.substance);
  const phase = ground.phases[0];
  const density = ground.def.mechanics.density[phase];
  const conductivity = ground.def.transport.conductivity[phase];
  if (phase === 'gas' || density === undefined || conductivity === undefined) {
    throw new Error(`surface: ${ground.id} is no ground: it needs a condensed phase that conducts`);
  }
  const capacity = density * props.ground.depth * grid.cellSize ** 2 * ground.cp[0];
  const surface: Surface = {
    grid,
    substance,
    terrain: props.terrain ?? new Float64Array(count),
    ground: { substance: ground, depth: props.ground.depth, capacity, conductivity },
    flowParams: props.flow,
    mass: new Float64Array(count),
    enthalpy: new Float64Array(count),
    // A substance's enthalpy is counted from its first phase at 0 K
    groundHeat: new Float64Array(count).fill(capacity * props.ground.temperature),
    temperature: new Float64Array(count),
    liquid: new Float64Array(count),
    solid: new Float64Array(count),
    heatCapacity: new Float64Array(count),
    coverage: new Float64Array(count),
    groundTemperature: new Float64Array(count),
    flow: createPipeFlow(grid),
    ledger: {
      convection: 0,
      radiation: 0,
      phaseExchange: 0,
      inflow: 0,
      contact: 0,
      electric: 0,
      massIn: 0,
      massOut: 0,
      ground: 0,
    },
    exchange: { heat: 0, vapor: 0, vaporEnthalpy: 0, intake: 0, intakeEnthalpy: 0 },
    scratch: Array.from({ length: SCRATCH_FIELDS }, () => new Float64Array(count)),
  };
  settleSurface(rules, surface);
  return surface;
}

/** m³ of the layer on a cell: its liquid, and its solid. */
export function liquidVolume(surface: Surface, cell: number): number {
  return surface.liquid[cell] / surface.substance.def.mechanics.density.liquid!;
}

export function solidVolume(surface: Surface, cell: number): number {
  const mass = surface.solid[cell];
  return mass > 0 ? mass / surface.substance.def.mechanics.density.solid! : 0;
}

/**
 * Temperature, phase split and cover of every cell from its mass and enthalpy. The specific
 * enthalpy is walked up the substance's curve: on a sloped piece it gives the temperature, on
 * a transition's jump the temperature is the transition's and the position in the jump is the
 * share already in the higher phase. What has turned to gas is no longer on the ground: it
 * leaves for the medium with its enthalpy.
 */
export function settleSurface(rules: Rules, surface: Surface): void {
  const { substance, mass, enthalpy, groundHeat, ledger, exchange } = surface;
  const { cp, base, transitions, phases } = substance;
  const cellArea = surface.grid.cellSize ** 2;
  const film = rules.content.filmThickness;
  const least = leastLayer(surface);
  for (let i = 0; i < mass.length; i++) {
    surface.groundTemperature[i] = groundHeat[i] / surface.ground.capacity;

    let m = mass[i];
    let phase = 0;
    let share = 0;
    let temperature = NaN;
    if (m > 0 && m < least) {
      // Less than a layer leaves as vapour; the ground keeps its heat
      ledger.massOut += m;
      exchange.vapor += m;
      m = 0;
    }
    if (m > 0) {
      const h = enthalpy[i] / m;
      for (;;) {
        if (phase === transitions.length) {
          temperature = (h - base[phase]) / cp[phase];
          break;
        }
        const transition = transitions[phase];
        const before = base[phase] + cp[phase] * transition.temperature;
        if (h <= before) {
          temperature = (h - base[phase]) / cp[phase];
          break;
        }
        if (h < before + transition.latentHeat) {
          temperature = transition.temperature;
          share = (h - before) / transition.latentHeat;
          break;
        }
        phase++;
      }
      const gas =
        phase === substance.gas ? m : phase + 1 === substance.gas && share > 0 ? m * share : 0;
      if (gas > 0) {
        const carried = gas * phaseEnthalpy(substance, substance.gas, temperature);
        m = phase === substance.gas ? 0 : m - gas;
        mass[i] = m;
        enthalpy[i] -= carried;
        ledger.phaseExchange -= carried;
        ledger.massOut += gas;
        exchange.vapor += gas;
        exchange.vaporEnthalpy += carried;
        share = 0;
      }
    }
    if (!(m > 0)) {
      // A cell that holds nothing has no enthalpy: what the last of the layer could not pay
      // for when it left, the ground it lay on pays
      groundHeat[i] += enthalpy[i];
      surface.groundTemperature[i] = groundHeat[i] / surface.ground.capacity;
      ledger.ground -= enthalpy[i];
      mass[i] = 0;
      enthalpy[i] = 0;
      surface.temperature[i] = NaN;
      surface.liquid[i] = 0;
      surface.solid[i] = 0;
      surface.heatCapacity[i] = 0;
      surface.coverage[i] = 0;
      continue;
    }

    const upper = m * share;
    const lower = m - upper;
    let liquid = 0;
    if (phase === substance.liquid) liquid = lower;
    else if (phase + 1 === substance.liquid) liquid = upper;
    surface.temperature[i] = temperature;
    surface.liquid[i] = liquid;
    surface.solid[i] = phases[phase] === 'solid' ? lower : 0;
    surface.heatCapacity[i] = share > 0 ? Infinity : m * cp[phase];
    const volume = liquidVolume(surface, i) + solidVolume(surface, i);
    surface.coverage[i] = Math.min(1, volume / (cellArea * film));
  }
}

/**
 * Put `mass` kg of the layer's substance at `temperature` (K) on a cell: rain, a spill. The
 * derived fields follow at the next settle.
 */
export function pourOnto(surface: Surface, cell: number, mass: number, temperature: number): void {
  const carried = mass * stableEnthalpy(surface.substance, temperature);
  surface.mass[cell] += mass;
  surface.enthalpy[cell] += carried;
  surface.ledger.inflow += carried;
  surface.ledger.massIn += mass;
}

export function totalMass(surface: Surface): number {
  let total = 0;
  for (let i = 0; i < surface.mass.length; i++) total += surface.mass[i];
  return total;
}

/** J held by the layer and the ground under it. */
export function totalEnergy(surface: Surface): number {
  let total = 0;
  for (let i = 0; i < surface.mass.length; i++) {
    total += surface.enthalpy[i] + surface.groundHeat[i];
  }
  return total;
}

/** J that crossed the surface's boundary since creation: what `totalEnergy` has grown by. */
export function energyReceived(surface: Surface): number {
  const { ledger } = surface;
  return (
    ledger.convection +
    ledger.radiation +
    ledger.phaseExchange +
    ledger.inflow +
    ledger.contact +
    ledger.electric
  );
}
