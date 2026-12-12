import { Physics } from '@physics';
import {
  gasDensity,
  heatTransferCoefficient,
  massTransferCoefficient,
  type Medium,
} from '../core/medium';
import type { Rules } from '../core/rules';
import { phaseEnthalpy, stableEnthalpy, type Substance } from '../core/substance';
import { vaporPressure } from '../core/vapor';
import {
  diffuseStep,
  diffusionStableStep,
  exchangeRates,
  exchangeStableStep,
} from '../solver/diffusion';
import { evenStep, pipeStableStep, pipeStep } from '../solver/pipes';
import { liquidVolume, settleSurface, solidVolume, type Surface } from './surface';

// Share of the stability bound a sub-step takes
export const SURFACE_SAFETY = 0.5;

/**
 * kg/(m²·s) of vapour leaving a surface of the substance at `temperature`; negative when the
 * medium's vapour condenses on it. The law of a body's evaporation: the boundary layer carries
 * the difference between the saturated vapour at the surface and the vapour in the medium.
 */
function vaporFlux(substance: Substance, medium: Medium, temperature: number): number {
  if (substance.gas < 0) return 0;
  const molarMass = substance.def.thermo.molarMass!;
  const surface = gasDensity(
    vaporPressure(substance, temperature, medium.pressure),
    molarMass,
    temperature,
  );
  const ambient = gasDensity(medium.vapor[substance.index], molarMass, medium.temperature);
  return massTransferCoefficient(medium) * (surface - ambient);
}

/** W/(m·K) of the layer on a cell, volume-weighted over its phases. */
function layerConductivity(surface: Surface, cell: number): number {
  const { conductivity } = surface.substance.def.transport;
  const liquid = liquidVolume(surface, cell);
  const solid = solidVolume(surface, cell);
  const volume = liquid + solid;
  if (!(volume > 0)) return 0;
  return (liquid * (conductivity.liquid ?? 0) + solid * (conductivity.solid ?? 0)) / volume;
}

/**
 * W/K between a cell's layer and the ground slab under it: half the layer's thickness and half
 * the slab's depth in series, over the area the layer covers.
 */
function groundLink(surface: Surface, cell: number): number {
  const cellArea = surface.grid.cellSize ** 2;
  const covered = surface.coverage[cell] * cellArea;
  const conductivity = layerConductivity(surface, cell);
  if (!(covered > 0) || !(conductivity > 0)) return 0;
  const thickness = (liquidVolume(surface, cell) + solidVolume(surface, cell)) / covered;
  const { ground } = surface;
  return covered / (thickness / (2 * conductivity) + ground.depth / (2 * ground.conductivity));
}

/** m² of a cell's liquid open to the medium: a film thinner than a surface holds lies in patches. */
function liquidArea(rules: Rules, surface: Surface, cell: number): number {
  const cellArea = surface.grid.cellSize ** 2;
  return Math.min(cellArea, liquidVolume(surface, cell) / rules.content.filmThickness);
}

/**
 * The bed the liquid flows over (the ground and the solid frozen onto it) and the depth of
 * liquid free to flow: what stands above the film the surface holds.
 */
function flowFields(rules: Rules, surface: Surface, bed: Float64Array, depth: Float64Array): void {
  const cellArea = surface.grid.cellSize ** 2;
  const film = rules.content.filmThickness;
  for (let i = 0; i < bed.length; i++) {
    bed[i] = surface.terrain[i] + solidVolume(surface, i) / cellArea;
    depth[i] = Math.max(0, liquidVolume(surface, i) / cellArea - film);
  }
}

/**
 * The liquid moves by virtual pipes, and takes its enthalpy with it: what crosses a face
 * leaves the giving cell as liquid at that cell's temperature.
 */
function flowPass(rules: Rules, surface: Surface, dt: number): void {
  const { grid, substance, flow, mass, enthalpy, temperature } = surface;
  const { width, height } = grid;
  const [bed, depth] = surface.scratch;
  flowFields(rules, surface, bed, depth);
  pipeStep(grid, bed, depth, flow, surface.flowParams, dt);

  const density = substance.def.mechanics.density.liquid!;
  const { volumeEast, volumeNorth } = flow;
  // J a face carries, signed as its volume: the liquid's enthalpy is that of the cell it leaves
  const carried = (volume: number, from: number, to: number): number =>
    density *
    volume *
    phaseEnthalpy(substance, substance.liquid, temperature[volume > 0 ? from : to]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = x + y * width;
      let volume = 0;
      let heat = 0;
      if (volumeEast[i] !== 0) {
        volume -= volumeEast[i];
        heat -= carried(volumeEast[i], i, i + 1);
      }
      if (volumeNorth[i] !== 0) {
        volume -= volumeNorth[i];
        heat -= carried(volumeNorth[i], i, i + width);
      }
      if (x > 0 && volumeEast[i - 1] !== 0) {
        volume += volumeEast[i - 1];
        heat += carried(volumeEast[i - 1], i - 1, i);
      }
      if (y > 0 && volumeNorth[i - width] !== 0) {
        volume += volumeNorth[i - width];
        heat += carried(volumeNorth[i - width], i - width, i);
      }
      mass[i] += density * volume;
      enthalpy[i] += heat;
    }
  }
}

/**
 * Heat and vapour: conduction between neighbouring cells of the layer and of the ground,
 * between the layer and the ground under it, convection and radiation to the medium,
 * evaporation and condensation. Every rate is read off the settled state and they are
 * committed together.
 */
function exchangePass(rules: Rules, surface: Surface, medium: Medium, dt: number): void {
  const { grid, substance, ground, mass, enthalpy, groundHeat, ledger, exchange } = surface;
  const { temperature, groundTemperature, coverage } = surface;
  const [potential, conductance, lateral, nextGround, condensed, dew] = surface.scratch;
  const count = mass.length;
  const cellArea = grid.cellSize ** 2;
  const emissivity = substance.def.surface.emissivity;
  const convection = heatTransferCoefficient(medium);

  for (let i = 0; i < count; i++) {
    const wet = mass[i] > 0;
    potential[i] = wet ? temperature[i] : 0;
    // W/K across a face of the layer: its conductivity times its thickness
    conductance[i] = wet
      ? (layerConductivity(surface, i) * (liquidVolume(surface, i) + solidVolume(surface, i))) /
        cellArea
      : 0;
  }
  exchangeRates(grid, potential, conductance, lateral);
  const groundDiffusivity = (ground.conductivity * ground.depth * cellArea) / ground.capacity;
  diffuseStep(grid, groundHeat, groundDiffusivity, dt, nextGround);

  // Vapour condensing: on the layer where there is one, as dew on the bare ground elsewhere.
  // A medium that is not boundless gives no more than it has
  let wanted = 0;
  for (let i = 0; i < count; i++) {
    const covered = coverage[i] * cellArea;
    const onLayer = mass[i] > 0 ? vaporFlux(substance, medium, temperature[i]) : 0;
    const onGround = vaporFlux(substance, medium, groundTemperature[i]);
    condensed[i] = onLayer < 0 ? -onLayer * covered * dt : 0;
    dew[i] = onGround < 0 ? -onGround * (cellArea - covered) * dt : 0;
    wanted += condensed[i] + dew[i];
  }
  const available = medium.supply
    ? Math.max(0, medium.supply[substance.index] - exchange.intake)
    : Infinity;
  const granted = wanted > available ? available / wanted : 1;
  const vaporEnthalpy =
    substance.gas < 0 ? 0 : phaseEnthalpy(substance, substance.gas, medium.temperature);

  for (let i = 0; i < count; i++) {
    let dM = 0;
    let dH = 0;
    let dG = nextGround[i] - groundHeat[i];
    if (mass[i] > 0) {
      const T = temperature[i];
      const covered = coverage[i] * cellArea;
      const fromGround = groundLink(surface, i) * (groundTemperature[i] - T) * dt;
      const convected = convection * covered * (medium.temperature - T) * dt;
      const radiated =
        emissivity *
        Physics.const.STEFAN_BOLTZMANN *
        covered *
        (medium.surroundings ** 4 - T ** 4) *
        dt;
      dH += lateral[i] * dt + fromGround + convected + radiated;
      dG -= fromGround;
      ledger.ground += fromGround;
      ledger.convection += convected;
      ledger.radiation += radiated;
      exchange.heat -= convected;

      const flux = vaporFlux(substance, medium, T);
      if (flux > 0) {
        const liquid = surface.liquid[i];
        let left = Math.min(flux * liquidArea(rules, surface, i) * dt, liquid);
        // Drying patches shrink in proportion to what is left of them and would never be
        // gone: the last trace of a drying film goes at once
        if (liquid - left < rules.content.traceMass) left = liquid;
        const carried = left * phaseEnthalpy(substance, substance.gas, T);
        dM -= left;
        dH -= carried;
        ledger.phaseExchange -= carried;
        ledger.massOut += left;
        exchange.vapor += left;
        exchange.vaporEnthalpy += carried;
      }
    }
    const arrived = (condensed[i] + dew[i]) * granted;
    if (arrived > 0) {
      const carried = arrived * vaporEnthalpy;
      // Dew arrives on the ground as the ground finds it: the heat it gave up condensing went
      // into the ground, not into a layer that was not there yet
      const settled = dew[i] * granted * stableEnthalpy(substance, groundTemperature[i]);
      const toGround = dew[i] * granted * vaporEnthalpy - settled;
      dM += arrived;
      dH += carried - toGround;
      dG += toGround;
      ledger.ground -= toGround;
      ledger.phaseExchange += carried;
      ledger.massIn += arrived;
      exchange.intake += arrived;
      exchange.intakeEnthalpy += carried;
    }
    mass[i] += dM;
    enthalpy[i] += dH;
    groundHeat[i] += dG;
  }
}

/**
 * s: the longest sub-step the settled state allows, the least of: surface waves on the deepest
 * free liquid (`pipeStableStep`); every cell's layer against its neighbours, and against what
 * is above and below it, each time its heat capacity over the sum of the conductances (ground,
 * air, and radiation and the pull of evaporation linearised); the ground slab likewise.
 */
export function surfaceStableStep(rules: Rules, surface: Surface, medium: Medium): number {
  const { grid, substance, ground, mass, temperature, heatCapacity, coverage } = surface;
  const [bed, depth, conductance, coupling] = surface.scratch;
  const count = mass.length;
  const cellArea = grid.cellSize ** 2;
  flowFields(rules, surface, bed, depth);
  let step = pipeStableStep(grid, depth, surface.flowParams.gravity);

  const convection = heatTransferCoefficient(medium);
  const emissivity = substance.def.surface.emissivity;
  const latentHeat = substance.gas < 0 ? 0 : substance.transitions[substance.liquid].latentHeat;
  let groundCoupling = 0;
  for (let i = 0; i < count; i++) {
    conductance[i] = 0;
    coupling[i] = 0;
    if (!(mass[i] > 0)) continue;
    const T = temperature[i];
    const covered = coverage[i] * cellArea;
    conductance[i] =
      (layerConductivity(surface, i) * (liquidVolume(surface, i) + solidVolume(surface, i))) /
      cellArea;
    const toGround = groundLink(surface, i);
    groundCoupling = Math.max(groundCoupling, toGround);
    // W/K the evaporation's draw of latent heat grows by as the liquid warms
    const pull =
      Math.max(0, vaporFlux(substance, medium, T + 1) - vaporFlux(substance, medium, T)) *
      liquidArea(rules, surface, i) *
      latentHeat;
    coupling[i] =
      toGround +
      convection * covered +
      4 * emissivity * Physics.const.STEFAN_BOLTZMANN * covered * T ** 3 +
      pull;
  }
  step = Math.min(step, exchangeStableStep(grid, heatCapacity, conductance));
  for (let i = 0; i < count; i++) {
    if (coupling[i] > 0) step = Math.min(step, heatCapacity[i] / coupling[i]);
  }
  // A slab cell against its four neighbours and the layer on it
  const groundDiffusivity = (ground.conductivity * ground.depth * cellArea) / ground.capacity;
  step = Math.min(
    step,
    1 / (1 / diffusionStableStep(grid, groundDiffusivity) + groundCoupling / ground.capacity),
  );
  return step;
}

/**
 * One sub-step of `h` seconds from the settled state, two passes each node-parallel: the liquid
 * flows, then heat and vapour are exchanged. `h` is the caller's to keep within
 * `surfaceStableStep`.
 */
export function substepSurface(rules: Rules, surface: Surface, medium: Medium, h: number): void {
  flowPass(rules, surface, h);
  settleSurface(rules, surface);
  exchangePass(rules, surface, medium, h);
  settleSurface(rules, surface);
}

/**
 * Advance the surface by `dt` seconds under a medium, in even sub-steps (`substepSurface`) no
 * longer than half of `surfaceStableStep`. Returns the sub-steps taken.
 */
export function stepSurface(rules: Rules, surface: Surface, medium: Medium, dt: number): number {
  let steps = 0;
  let remaining = dt;
  settleSurface(rules, surface);
  while (remaining > 0) {
    const h = evenStep(remaining, SURFACE_SAFETY * surfaceStableStep(rules, surface, medium));
    substepSurface(rules, surface, medium, h);
    remaining = h < remaining ? remaining - h : 0;
    steps++;
  }
  return steps;
}
