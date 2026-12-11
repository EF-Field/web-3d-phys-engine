import type { Air } from '../air/air';
import { airOverlap } from '../air/coupling';
import type { AirDraw, AirDrawn } from '../air/draws';
import type { Box } from '../core/geometry';
import type { Rules } from '../core/rules';
import { burnYield } from '../core/step';
import type { ReactiveBodyComponent } from './ReactiveBodyComponent';

// What a body and the air's cells ask and answer each other: the gas the body took in and the
// oxygen for what it asked to burn go out as a draw, and the air's answer grants the burning.

// A box with no volume (a flat layer) widened to the cell it lies in, as `sampleAir` takes it
export function thickened(box: Box): Box {
  return { center: box.center, size: box.size.map((size) => Math.max(size, 1e-6)) as Box['size'] };
}

/**
 * What a body asks of the air after its step, as a draw on the cells `box` overlaps: the gas
 * it took in (its account is cleared of it: the J the intake was reckoned to bring is charged
 * to the heat the body gives the air, and what the air says the gas held when it left its
 * cells is given back), and the oxygen for what it asked to burn, to be used where it is
 * taken. Each draw is entered in `reactive.awaiting`; undefined where there is nothing to ask
 * or the box lies beyond the grid, and what was asked to burn there is granted.
 */
export function drawOf(
  rules: Rules,
  air: Air,
  box: Box,
  reactive: ReactiveBodyComponent,
  dt: number,
): AirDraw | undefined {
  const { exchange } = reactive.body;
  const burning = reactive.burning!;
  const burns = burning.asked.splice(0);
  // With nothing burning, what the flame gave its fuel was the air's
  if (burns.length === 0) {
    exchange.heat -= burning.fed;
    burning.fed = 0;
  }
  const takes = air.gases.some((s) => exchange.intake[s] > 0);
  if (!takes && burns.length === 0) return undefined;
  let overlap = airOverlap(air, box);
  const total = overlap.inside + overlap.outside;
  const inside = total > 0 ? overlap.inside / total : 1;
  // A body with no volume of its own lies within one cell
  if (overlap.cells.length === 0) {
    overlap = airOverlap(air, { center: box.center, size: [1e-6, 1e-6, 1e-6] });
  }
  if (overlap.cells.length === 0 || !(overlap.inside > 0)) {
    burning.granted.push(...burns);
    burning.answered += dt;
    return undefined;
  }
  const { cells } = overlap;
  // From each cell in proportion to what it holds, as far as the copy here knows
  const split = (s: number, wanted: number): number[] => {
    const left = cells.map((c) => Math.max(0, air.masses[s * air.cells + c]));
    const held = left.reduce((sum, mass) => sum + mass, 0);
    return cells.map((_, k) =>
      held > 0 ? (wanted * left[k]) / held : (wanted * overlap.volumes[k]) / overlap.inside,
    );
  };
  const masses = new Map<number, number[]>();
  for (const s of air.gases) {
    const wanted = exchange.intake[s] * inside;
    if (wanted > 0) masses.set(s, split(s, wanted));
  }
  exchange.heat -= exchange.intakeEnthalpy;
  exchange.intake.fill(0);
  exchange.intakeEnthalpy = 0;
  let use: AirDraw['use'];
  let fed = 0;
  if (burns.length > 0) {
    const oxygen = rules.oxygen.index;
    const yields = burns.map((burn) => burnYield(rules, burn));
    const asked = yields.reduce((sum, each) => sum + each.oxygen, 0) * inside;
    const parts = split(oxygen, asked);
    const shares = parts.map((part) => (asked > 0 ? (part / asked) * inside : 0));
    const gases = new Map<number, { mass: number[]; enthalpy: number[] }>();
    // What the flame gave its fuel came out of the flame, not out of the air around it: it is
    // taken off what the burning gives the cells
    const given = yields.reduce((sum, each) => sum + each.heat, 0) * inside;
    fed = Math.min(given, burning.fed);
    burning.fed -= fed;
    const heat = shares.map((share) => (inside > 0 ? (-fed * share) / inside : 0));
    for (const made of yields) {
      shares.forEach((share, k) => (heat[k] += made.heat * share));
      if (made.gas < 0) continue;
      let gas = gases.get(made.gas);
      if (!gas)
        gases.set(made.gas, (gas = { mass: cells.map(() => 0), enthalpy: cells.map(() => 0) }));
      shares.forEach((share, k) => {
        gas.mass[k] += made.mass * share;
        gas.enthalpy[k] += made.enthalpy * share;
      });
    }
    masses.set(
      oxygen,
      parts.map((part, k) => part + (masses.get(oxygen)?.[k] ?? 0)),
    );
    use = { substance: oxygen, heat, gases };
  }
  reactive.awaiting.push({ burns, outside: 1 - inside, fed, span: dt });
  return { cells, masses, use };
}

/**
 * The air's answer to a body's draws: what its askings were served of the oxygen they wanted
 * is granted to burn in its next step, and the rest is free again. What it carried off comes
 * with the J it held in the cells it left.
 */
export function receiveDrawn(rules: Rules, reactive: ReactiveBodyComponent, drawn: AirDrawn): void {
  reactive.body.exchange.heat += drawn.enthalpy;
  const burning = reactive.burning;
  if (!burning) return;
  const oxygen = rules.oxygen.index;
  const asked = drawn.asked.get(oxygen) ?? 0;
  const served = asked > 0 ? Math.min(1, (drawn.masses.get(oxygen) ?? 0) / asked) : 1;
  for (const { burns, outside, fed, span } of reactive.awaiting.splice(0, drawn.draws)) {
    burning.answered += span;
    // As far as the burning did not happen, what the flame gave its fuel is owed the air again
    reactive.body.exchange.heat -= fed * (1 - served);
    for (const burn of burns) {
      const mass = burn.mass * (outside + (1 - outside) * served);
      burning.reserved[rules.reactions[burn.reaction].reactant] -= burn.mass - mass;
      burning.granted.push({ ...burn, mass });
    }
  }
}
