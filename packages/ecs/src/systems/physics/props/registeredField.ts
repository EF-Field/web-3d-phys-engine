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
  // Takes the field out of the simulation
  release(): void;
}
