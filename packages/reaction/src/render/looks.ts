import { phaseMassOf, type Body } from '../core/body';
import type { Rules } from '../core/rules';
import type { Rgb } from './glow';

// Linear colors of the condensed phases, by substance and phase
export const ASH_COLOR: Rgb = [0.55, 0.55, 0.55];
export const LOOKS: Record<string, Partial<Record<'solid' | 'liquid', Rgb>>> = {
  water: { solid: [0.75, 0.9, 1.0], liquid: [0.1, 0.3, 0.7] },
  wood: { solid: [0.45, 0.28, 0.12] },
  char: { solid: [0.02, 0.02, 0.02] },
  ash: { solid: ASH_COLOR },
  iron: { solid: [0.35, 0.36, 0.4], liquid: [0.5, 0.4, 0.35] },
};

/** Volume-weighted color of the condensed phases the body holds, but for the substances left out. */
export function compositionColor(
  rules: Rules,
  body: Pick<Body, 'phaseMass'>,
  leftOut: ReadonlySet<string> = new Set(),
): Rgb {
  const color: Rgb = [0, 0, 0];
  let volume = 0;
  for (const substance of rules.substances) {
    const looks = LOOKS[substance.id];
    if (!looks || leftOut.has(substance.id)) continue;
    for (let phase = 0; phase < substance.phases.length; phase++) {
      const name = substance.phases[phase];
      if (name === 'gas') continue;
      const look = looks[name];
      const density = substance.def.mechanics.density[name];
      const mass = phaseMassOf(body, substance.index, phase);
      if (!look || !density || mass === 0) continue;
      const share = mass / density;
      volume += share;
      for (let i = 0; i < 3; i++) color[i] += look[i] * share;
    }
  }
  if (volume === 0) return [0, 0, 0];
  return [color[0] / volume, color[1] / volume, color[2] / volume];
}
