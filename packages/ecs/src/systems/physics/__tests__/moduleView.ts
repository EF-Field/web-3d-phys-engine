import { SpatialIndex } from '../../../core/spatial/SpatialIndex';
import { FieldModules } from '../props/modules/FieldModules';
import type { PropWorld } from '../props/simulation/PropWorld';
import { PropState } from '../props/protocol';

const FLAT = [0, 0, 0, 1];

/** The modules of a field of `count` props of no simulation: every prop's layer is `layer`. */
export function moduleField(count: number, cellSize: number, layer: number) {
  // Nothing here is stepped by a world, so no cluster ever has a ball to give back
  const freeBall: PropWorld['freeBall'] = () => {};
  const modules = new FieldModules(
    count,
    { heap: { cellSize, bulk: 1 }, clusters: true },
    {
      unit: 1,
      masses: new Float64Array(count).fill(0.001),
      halves: new Float64Array(3 * count).fill(layer / 2),
    },
    1,
    { freeBall, index: new SpatialIndex() },
    'test',
  );
  const { rows } = modules;
  const heap = modules.heap!;
  return {
    ...modules,
    heap,
    flight: modules.flight!,
    embodied: modules.embodied!,
    clusters: modules.clusters!,
    /** Lays a prop in the heaps, coming to rest at `position`. */
    lay(index: number, position: [number, number, number]) {
      rows.enter(index, position, FLAT);
      heap.lay(index, position, FLAT);
    },
  };
}

/** What a test asks of a field's props by number. */
export function moduleView({ rows, ...modules }: FieldModules) {
  const flight = modules.flight!;
  const is = (index: number, state: number) => rows.holderOf(index)?.state === state;
  return {
    pose: rows.pose,
    clusters: modules.clusters!,
    flight,
    /** Out of the world, wherever its modules have it. */
    holds: (index: number) => rows.holderOf(index) !== undefined,
    flies: (index: number) => is(index, PropState.FLYING),
    inCluster: (index: number) => is(index, PropState.CLUSTERED),
    /** Sets a prop flying from `position` over ground at 0. */
    loft(index: number, position: [number, number, number], velocity: [number, number, number]) {
      rows.enter(index, position, FLAT, velocity);
      flight.take(index, 0);
    },
  };
}
