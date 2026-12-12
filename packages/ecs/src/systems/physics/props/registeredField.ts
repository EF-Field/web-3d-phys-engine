import type { FieldOutput } from './protocol';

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
  // Takes the field out of the simulation
  release(): void;
}
