import type { AirDraw, AirDrawn } from '../air/draws';
import type { AirTie } from '../air/ties';
import type { GasVolume } from '../core/gas';
import type { Vec3 } from '../core/geometry';
import type { Medium } from '../core/medium';
import type { ReactionContent } from '../core/rules';
import type { PropMatter, PropStore } from './props';

// What passes between a scene and the reactions stepped on another thread (world/remote.ts on
// the scene's side, world/world.ts on the other): one input, one output, one in flight at a time.

/** A call on a field's reacting props (PropStore), as floats: the call, then its arguments. */
export const PROP_CALL = {
  enter: 1,
  park: 2,
  discard: 3,
  place: 4,
  heat: 5,
  unheat: 6,
  clear: 7,
} as const;
export const PROP_CALL_FLOATS = 8;

/** Makes the calls `calls` holds (`count` of them) on `props`. */
export function replayPropCalls(props: PropStore, calls: Float64Array, count: number): void {
  for (let at = 0; at < count * PROP_CALL_FLOATS; at += PROP_CALL_FLOATS) {
    const index = calls[at + 1];
    const b = calls[at + 2];
    const c = calls[at + 3];
    switch (calls[at]) {
      case PROP_CALL.enter:
        props.enter(index, b, c);
        break;
      case PROP_CALL.park:
        props.park(index);
        break;
      case PROP_CALL.discard:
        props.discard(index);
        break;
      case PROP_CALL.place:
        props.place(index, b, c, calls[at + 4], calls[at + 5], calls[at + 6], calls[at + 7]);
        break;
      case PROP_CALL.heat:
        props.heat(index, b, c);
        break;
      case PROP_CALL.unheat:
        props.unheat(index);
        break;
      case PROP_CALL.clear:
        props.clear();
        break;
      default:
        throw new Error(`reaction protocol: no prop call ${calls[at]}`);
    }
  }
}

/** The grid of the scene's air, its conserved quantities and its flow in shared memory. */
export interface AirGrid {
  size: [number, number, number];
  cellSize: number;
  open: { sides: boolean; top: boolean };
  masses: Float64Array;
  enthalpy: Float64Array;
  u: Float64Array;
  v: Float64Array;
  w: Float64Array;
}

export interface FieldInput {
  id: string;
  // The field's matter by its kinds, the first time and when its props are made anew
  matter?: readonly (PropMatter | undefined)[];
  ambient: number;
  // The calls since the last input (PROP_CALL), `count` of them; the buffer comes back
  calls: Float64Array;
  count: number;
  // PropStore.applied after the last of them
  applied: number;
  // A buffer the rows may be written into, when it is large enough
  rows?: Float64Array;
}

export interface ReactionInput {
  // The rules' content: the first time, and when the scene's rules are others (everything
  // held under the old ones goes)
  content?: ReactionContent;
  // s of the scene's time to step
  span: number;
  medium: Medium;
  windDirection: Vec3;
  air: {
    // The first time and when the grid is another
    grid?: AirGrid;
    // m: its corner now
    origin: Vec3;
    wind: Vec3;
    reservoir: GasVolume;
  };
  fields: FieldInput[];
  // The air's answers since the last input, by prop uid
  drawn: [number, AirDrawn][];
  exchanged: [number, number][];
}

export interface FieldOutput {
  id: string;
  rows: Float64Array;
  count: number;
  reported: number;
  burnt: number[];
  // The input's buffer of calls, to be used again
  calls: Float64Array;
}

export interface ReactionOutput {
  fields: FieldOutput[];
  air: {
    // m: the grid's corner the cells below are counted from
    origin: Vec3;
    // What the props gave the cells and took: `changes` triples of cell, slot (AirChanges) and
    // amount
    changed: Float64Array;
    changes: number;
    // What that did to the air's ledger
    heat: number;
    deposited: Float64Array;
    depositedEnthalpy: number;
    unmet: Float64Array;
    // What the props asked of the cells in each step, by prop uid, and their ties after the last
    draws: Map<number, AirDraw>[];
    ties: Map<number, AirTie>;
    // The boxes whose cells were read (m): `watches` of two corners each
    watched: Float64Array;
    watches: number;
  };
}

/** The reactions on another thread, as the scene's side calls them. */
export interface ReactionService {
  run(input: ReactionInput): Promise<ReactionOutput>;
}
