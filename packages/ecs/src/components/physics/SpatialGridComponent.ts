import { mat4 } from 'gl-matrix';
import { Component } from '../../core/ecs/Component';
import type { Entity } from '../../core/ecs/Entity';
import type { ComponentType, EntityType, IComponent } from '../../core/ecs/types';
import type { SpatialGrid } from '../../core/spatial/SpatialGrid';
import { SpatialIndex } from '../../core/spatial/SpatialIndex';
import { Transform3DComponent } from './Transform3DComponent';

/** A kind of entity laid into a grid of its own each step. */
export interface EntityPopulation {
  /** Cell width, world units. */
  cellSize: number;
  /** Columns instead of cells: y is ignored. */
  planar?: boolean;
  /** The entities carrying every one of these components. */
  with: readonly ComponentType<IComponent>[];
  /** Of those, the entities of these types only. */
  types?: readonly EntityType[];
  /**
   * Puts the entity into the grid as `thing`: a point, a sphere or a box. By default the point
   * its Transform3D places it at, in the world.
   */
  place?: (entity: Entity, grid: SpatialGrid, thing: number) => void;
}

const scratch = mat4.create();

/**
 * The step's grids of the world's entities, one per population a system tracks, shared by every
 * system that searches the same population: each is laid out the first time it is asked for in
 * a step (SpatialGridSystem starts the steps). A grid holds an entity as its place in the
 * population's `members` this step.
 */
export class SpatialGridComponent extends Component {
  static componentName = 'SpatialGrid';
  readonly index = new SpatialIndex();
  private readonly specs = new Map<string, EntityPopulation>();
  private readonly lists = new Map<string, Entity[]>();
  // What the world holds with given components, once SpatialGridSystem has said
  private source: ((components: readonly ComponentType<IComponent>[]) => readonly Entity[]) | null =
    null;

  constructor() {
    super(SpatialGridComponent.componentName);
  }

  /** Tracks a population; tracking it again with the same name is an error. */
  track(name: string, population: EntityPopulation): void {
    if (this.specs.has(name)) throw new Error(`SpatialGridComponent: '${name}' is tracked already`);
    this.specs.set(name, population);
    this.lists.set(name, []);
    if (this.source) this.define(name);
  }

  /** Whether a population is tracked. */
  tracks(name: string): boolean {
    return this.specs.has(name);
  }

  /** The population's grid this step. */
  grid(name: string): SpatialGrid {
    return this.index.grid(name);
  }

  /** The population's entities this step, by the number its grid holds each as. */
  members(name: string): readonly Entity[] {
    this.index.grid(name);
    return this.lists.get(name)!;
  }

  /** Visits, once each, the population's entities in the cells a sphere's bounding box reaches. */
  near(
    name: string,
    x: number,
    y: number,
    z: number,
    radius: number,
    visit: (entity: Entity) => void,
  ): void {
    const grid = this.index.grid(name);
    const list = this.lists.get(name)!;
    grid.around(x, y, z, radius, (thing) => visit(list[thing]));
  }

  /** Says where the population's entities come from: what the world holds with given components. */
  bind(source: (components: readonly ComponentType<IComponent>[]) => readonly Entity[]): void {
    if (this.source) return;
    this.source = source;
    for (const name of this.specs.keys()) this.define(name);
  }

  private define(name: string): void {
    const spec = this.specs.get(name)!;
    const list = this.lists.get(name)!;
    this.index.define(name, {
      cellSize: spec.cellSize,
      planar: spec.planar,
      fill: (grid) => {
        list.length = 0;
        for (const entity of this.source!(spec.with)) {
          if (spec.types && !spec.types.includes(entity.type)) continue;
          const thing = list.length;
          list.push(entity);
          if (spec.place) {
            spec.place(entity, grid, thing);
            continue;
          }
          const transform = entity.tryGetComponent(Transform3DComponent);
          if (!transform) continue;
          const m = transform.getWorldMatrix(scratch);
          grid.insert(thing, m[12], m[13], m[14]);
        }
      },
    });
  }

  reset(): void {
    super.reset();
    this.index.clear();
    this.specs.clear();
    this.lists.clear();
    this.source = null;
  }
}
