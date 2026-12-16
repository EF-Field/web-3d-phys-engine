import type { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import type { Vec3 } from '../../../../types/types';
import type { PropModuleSettings, PropTable } from '../protocol';
import type { PropWorld } from '../simulation/PropWorld';
import { SHELLS } from './cluster/arrangement';
import { JetBurst } from './cluster/burst';
import { Clusters } from './cluster/Clusters';
import { FIELD_COHESION } from './cluster/cohesion';
import { Crowd, CROWD_CELL } from './Crowd';
import { Embodied } from './Embodied';
import { Fading } from './Fading';
import { Flight } from './Flight';
import { Heap } from './Heap';
import { Lying } from './Lying';
import type { FreeRole, PropHolder, PropModule, PropRoles, RestRole } from './PropModule';
import { PropRows, type PropRowsSettings } from './PropRows';
import { Tumbling } from './Tumbling';

/**
 * The modules a field of loose props is composed of, as its settings have it. Every prop of the
 * field takes part: props that behave otherwise are a field of their own. A field without modules
 * is bodies of the world and nothing more (PropBodies).
 */
export class FieldModules {
  readonly rows: PropRows;
  // Where those in free motion are, and those at rest
  readonly free: PropModule & PropHolder & FreeRole;
  readonly rest: PropModule & PropHolder & RestRole;
  // `free` and `rest` where they are these
  readonly flight: Flight | undefined;
  readonly heap: Heap | undefined;
  readonly embodied: Embodied | undefined;
  readonly clusters: Clusters | undefined;
  /**
   * In the order they answer a stage: what holds props together ahead of what flies, so that what
   * a blow frees is not struck by it again as it flies (FreeRole.hit).
   */
  readonly all: readonly PropModule[];

  /** `length`: the field's longest prop, world units. `name` tells its grids in `world.index`. */
  constructor(
    count: number,
    { motion = 'flight', heap, clusters, crowd, lifetime }: PropModuleSettings,
    of: Omit<PropRowsSettings, 'cellSize' | 'bulk'>,
    length: number,
    world: Pick<PropWorld, 'freeBall'> & { readonly index: SpatialIndex },
    name: string,
  ) {
    const { index } = world;
    this.rows = new PropRows(count, { ...of, ...(heap ?? { cellSize: length, bulk: 1 }) });
    const { rows } = this;
    // Each is handed the others by the parts they play, filled in as they are made
    const roles = {} as PropRoles;
    if (heap) this.heap = new Heap(rows, roles, index, `heaps:${name}`);
    this.rest = roles.rest = this.heap ?? new Lying(rows, roles);
    if (motion === 'flight') {
      this.flight = new Flight(rows, roles, index, `flights:${name}`, CROWD_CELL * length);
      this.embodied = roles.bodies = new Embodied(rows, roles);
    }
    this.free = roles.free = this.flight ?? new Tumbling(rows, roles);
    if (clusters) {
      const parts = { arrangement: SHELLS, cohesion: FIELD_COHESION, burst: new JetBurst() };
      this.clusters = new Clusters(rows, roles, parts, index, `clusters:${name}`, world);
      roles.clusters = this.clusters;
    }
    const all: (PropModule | undefined)[] = [
      this.clusters,
      this.rest,
      this.free,
      this.embodied,
      crowd && this.flight ? new Crowd(rows, this.flight) : undefined,
      lifetime === undefined ? undefined : new Fading(rows, lifetime),
    ];
    this.all = all.filter((module) => module !== undefined);
  }

  /** How many props are where the main thread knows them as `state`, at rest or in free motion. */
  sizeOf(state: number): number {
    let size = 0;
    for (const holder of [this.free, this.rest]) if (holder.state === state) size += holder.size;
    return size;
  }

  /** Sets every prop in free motion as `table` has them. */
  release({ count, positions, rotations, velocities, spins }: PropTable): void {
    const position: Vec3 = [0, 0, 0];
    const rotation = [0, 0, 0, 1];
    const velocity: Vec3 = [0, 0, 0];
    const spin: Vec3 = [0, 0, 0];
    for (let index = 0; index < count; index++) {
      for (let k = 0; k < 3; k++) {
        position[k] = positions[3 * index + k];
        velocity[k] = velocities[3 * index + k];
        spin[k] = spins[3 * index + k];
      }
      for (let k = 0; k < 4; k++) rotation[k] = rotations[4 * index + k];
      this.rows.enter(index, position, rotation, velocity);
      this.free.take(index, -Infinity, false, spin);
    }
  }

  /** Takes a prop out of whichever module it is in: it is put elsewhere. */
  remove(index: number): void {
    this.rows.give(index, 0);
  }

  /** The field is gone: gives back what its modules hold outside it. */
  leave(): void {
    for (const module of this.all) module.leave?.();
  }
}
