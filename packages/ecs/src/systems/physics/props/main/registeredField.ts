import { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import { PropPlaces } from './PropPlaces';
import { type FieldOutput, POSE_FLOATS } from '../protocol';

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
  // Whether its props are drawn tinted by their states (RigidPropsComponent.highlight); undefined till first
  // drawn
  tinted: boolean | undefined;
  // Props to draw once as they are shown: drawn at another slot of their batch since the last
  // result was taken, or written by it out of view
  moved: number[];
  // The poses (POSE_FLOATS a prop) as drawn now, and the two the props drawn between results are
  // blended between: as drawn when the last result was taken, and as it wrote them (copied from its
  // output once: the simulation writes it again while they are drawn)
  shown: Float32Array;
  from: Float32Array;
  to: Float32Array;
  // Where the props are in `to`, to look for those a place holds
  places: PropPlaces;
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

/**
 * A field of `count` props registered as `id`, its output in `output`, in a world of `unit` units a
 * metre, nothing drawn yet. Its props are looked for in `index`.
 */
export function registeredField(
  id: number,
  output: FieldOutput,
  count: number,
  unit: number,
  bulk: number | undefined,
  release: () => void,
  index = new SpatialIndex(),
): RegisteredField {
  const to = new Float32Array(count * POSE_FLOATS);
  const places = new PropPlaces(to, unit, index, `props:${id}`);
  return {
    id,
    output,
    bulk,
    tinted: undefined,
    moved: [],
    shown: new Float32Array(count * POSE_FLOATS),
    from: new Float32Array(count * POSE_FLOATS),
    to,
    places,
    blending: [],
    inBlend: new Uint8Array(count),
    placing: [],
    placed: [],
    release: () => {
      places.leave();
      release();
    },
  };
}
