import { SpatialGridComponent } from '../../components/physics/SpatialGridComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { Entity } from '../../core/ecs/Entity';
import { System } from '../../core/ecs/System';

/**
 * Starts each logic step's spatial grids: every population a system tracks on the world's
 * SpatialGridComponent is laid out anew the first time it is searched after this, once for all
 * the systems that search it. Runs first (SPATIAL_GRID), so a later system's search sees where
 * the entities are this step.
 */
export class SpatialGridSystem extends System {
  private gridEntity: Entity | null = null;

  constructor() {
    super('SpatialGridSystem', SystemPriorities.SPATIAL_GRID, 'logic');
  }

  init(): void {
    if (!this.world.getEntitiesWithComponents([SpatialGridComponent])[0]) {
      const entity = this.world.createEntity('other');
      entity.addComponent(this.world.createComponent(SpatialGridComponent, undefined));
      this.world.addEntity(entity);
      this.gridEntity = entity;
    }
    super.init();
    this.gridComponent?.bind((components) => this.world.getEntitiesWithComponents(components));
  }

  update(): void {
    const grids = this.gridComponent;
    if (!grids) return;
    grids.index.step();
  }

  destroy(): void {
    if (this.gridEntity) this.world.removeEntity(this.gridEntity);
    this.gridEntity = null;
  }
}
