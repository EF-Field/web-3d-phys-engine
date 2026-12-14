import { type FieldOutput, ROW_FLOATS } from './protocol';

/**
 * A RigidPropsComponent's field as registered with the prop simulation (PropWorldSystem): the
 * system registers it, the component holds it, and detaching the component (its entity removed,
 * or the component taken off) unregisters it.
 */
export interface RegisteredField {
  id: number;
  // Where the simulation writes the field's props' poses and states
  output: FieldOutput;
  // The heap looseness last passed on to the simulation
  bulk: number | undefined;
  // Whether its props are drawn tinted by their states (a pile's highlight); undefined till first
  // drawn
  tinted: boolean | undefined;
  // Props drawn at another slot of their batch since the last result was taken
  moved: number[];
  // The rows as drawn now, and the two the props drawn between results are blended between: as
  // drawn when the last result was taken, and as it wrote them (copied: the simulation writes its
  // output again while they are drawn)
  shown: Float32Array;
  from: Float32Array;
  to: Float32Array;
  // The props being blended from `from` to `to`, and a flag per prop of whether it is
  blending: number[];
  inBlend: Uint8Array;
  // Props placed by the commands gathered for the next call, and by those of the call out: a
  // placed prop is drawn where it is put, not blended there
  placing: number[];
  placed: number[];
  // Takes the field out of the simulation
  release(): void;
}

/** A field of `count` props registered as `id`, its output in `output`, nothing drawn yet. */
export function registeredField(
  id: number,
  output: FieldOutput,
  count: number,
  bulk: number | undefined,
  release: () => void,
): RegisteredField {
  return {
    id,
    output,
    bulk,
    tinted: undefined,
    moved: [],
    shown: new Float32Array(count * ROW_FLOATS),
    from: new Float32Array(count * ROW_FLOATS),
    to: new Float32Array(count * ROW_FLOATS),
    blending: [],
    inBlend: new Uint8Array(count),
    placing: [],
    placed: [],
    release,
  };
}
