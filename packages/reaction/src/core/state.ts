import type { Phase } from './substance';

/** A number read off a carrier's conserved quantities, for states to be derived from. */
export type Observable =
  | { kind: 'temperature' }
  // Liquid held over the liquid the carrier can hold
  | { kind: 'saturation' }
  // Mass of a substance, or of several together, (in one phase, or all) over the carrier's mass
  | { kind: 'massFraction'; substance: string | string[]; phase?: Phase }
  // W released by a reaction per kg of the carrier
  | { kind: 'reactionPower'; reaction: string }
  // W of the carrier's own flame per kg of the carrier: burning strong enough to stand as a
  // flame over it
  | { kind: 'flamePower' }
  // V the carrier stands at against the earth, either sign
  | { kind: 'potential' };

/**
 * A state is a snapshot derived from the conserved quantities, with separate thresholds for
 * entering and leaving it. `enter > exit`: the state holds while the observable is high;
 * `enter < exit`: while it is low.
 */
export interface StateDef {
  id: string;
  observable: Observable;
  enter: number;
  exit: number;
}

export function nextState(active: boolean, value: number, def: StateDef): boolean {
  const high = def.enter > def.exit;
  if (active) return high ? value > def.exit : value < def.exit;
  return high ? value >= def.enter : value <= def.enter;
}
