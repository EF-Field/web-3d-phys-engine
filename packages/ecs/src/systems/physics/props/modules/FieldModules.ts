import type { SpatialIndex } from '../../../../core/spatial/SpatialIndex';
import type { PropModuleSettings } from '../protocol';
import type { PropWorld } from '../simulation/PropWorld';
import { SHELLS } from './cluster/arrangement';
import { JetBurst } from './cluster/burst';
import { Clusters } from './cluster/Clusters';
import { FIELD_COHESION } from './cluster/cohesion';
import { Crowd, CROWD_CELL } from './Crowd';
import { Embodied } from './Embodied';
import { Flight } from './Flight';
import { Heap } from './Heap';
import type { PropModule, PropRoles } from './PropModule';
import { PropRows, type PropRowsSettings } from './PropRows';

/**
 * The modules a field of loose props is composed of, as its settings have it. Every prop of the
 * field takes part: props that behave otherwise are a field of their own. A field without modules
 * is bodies of the world and nothing more (PropBodies).
 */
export class FieldModules {
  readonly rows: PropRows;
  readonly heap: Heap;
  readonly flight: Flight;
  readonly embodied: Embodied;
  readonly clusters: Clusters | undefined;
  /**
   * In the order they answer a stage: what holds props together ahead of what flies, so that what
   * a blow frees is not struck by it again as it flies (FreeRole.hit).
   */
  readonly all: readonly PropModule[];

  /** `length`: the field's longest prop, world units. `name` tells its grids in `world.index`. */
  constructor(
    count: number,
    { heap, clusters, crowd }: PropModuleSettings,
    of: Omit<PropRowsSettings, 'cellSize' | 'bulk'>,
    length: number,
    world: Pick<PropWorld, 'freeBall'> & { readonly index: SpatialIndex },
    name: string,
  ) {
    const { index } = world;
    this.rows = new PropRows(count, { ...of, ...heap });
    // Each is handed the others by the parts they play, filled in as they are made
    const roles = {} as PropRoles;
    this.heap = roles.rest = new Heap(this.rows, roles, index, `heaps:${name}`);
    this.flight = roles.free = new Flight(
      this.rows,
      roles,
      index,
      `flights:${name}`,
      CROWD_CELL * length,
    );
    this.embodied = roles.bodies = new Embodied(this.rows, roles);
    if (clusters) {
      const parts = { arrangement: SHELLS, cohesion: FIELD_COHESION, burst: new JetBurst() };
      this.clusters = new Clusters(this.rows, roles, parts, index, `clusters:${name}`, world);
      roles.clusters = this.clusters;
    }
    this.all = [
      ...(this.clusters ? [this.clusters] : []),
      this.heap,
      this.flight,
      this.embodied,
      ...(crowd ? [new Crowd(this.rows, this.flight)] : []),
    ];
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
