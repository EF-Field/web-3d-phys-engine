import { ShapeComponent } from '../components/physics/shape/ShapeComponent';
import type { SpatialGridComponent } from '../components/physics/SpatialGridComponent';
import { TransformComponent } from '../components/physics/TransformComponent';
import type { Entity } from '../core/ecs/Entity';
import type { EntityType } from '../core/ecs/types';
import type { SpatialGrid } from '../core/spatial/SpatialGrid';

/**
 * The populations the dormant 2D gameplay systems search, by what they search for: entities
 * placed on the screen plane by their 2D TransformComponent (x, y; z = 0), those with a shape
 * by the box it covers. One grid per population, shared by every system that asks for it.
 */
export type ScreenPopulation = 'collision' | 'damage' | 'pickup' | 'object' | 'obstacle';

// Cells a hundred screen units across
const SCREEN_CELL = 100;

const TYPES: Record<ScreenPopulation, readonly EntityType[]> = {
  collision: ['enemy', 'player', 'projectile', 'areaEffect', 'object', 'obstacle'],
  damage: ['enemy', 'projectile', 'areaEffect'],
  pickup: ['pickup'],
  object: ['object'],
  obstacle: ['obstacle'],
};

/** The name of a screen population on `grids`, tracked there on first use. */
export function screenPopulation(
  grids: SpatialGridComponent,
  population: ScreenPopulation,
): string {
  const name = `screen:${population}`;
  if (!grids.tracks(name)) {
    grids.track(name, {
      cellSize: SCREEN_CELL,
      with: [TransformComponent],
      types: TYPES[population],
      place: placeOnScreen,
    });
  }
  return name;
}

/** Visits, once each, the screen population's entities in the cells around `position`. */
export function nearOnScreen(
  grids: SpatialGridComponent,
  population: ScreenPopulation,
  position: ArrayLike<number>,
  radius: number,
  visit: (entity: Entity) => void,
): void {
  grids.near(screenPopulation(grids, population), position[0], position[1], 0, radius, visit);
}

function placeOnScreen(entity: Entity, grid: SpatialGrid, thing: number): void {
  const [x, y] = entity
    .getComponent<TransformComponent>(TransformComponent.componentName)
    .getPosition();
  const size = entity.tryGetComponent(ShapeComponent)?.getSize();
  if (!size) {
    grid.insert(thing, x, y, 0);
    return;
  }
  grid.insertBox(thing, x - size[0] / 2, y - size[1] / 2, 0, x + size[0] / 2, y + size[1] / 2, 0);
}

/** The ids of the screen population's entities in the cells around `position`. */
export function idsNearOnScreen(
  grids: SpatialGridComponent,
  population: ScreenPopulation,
  position: ArrayLike<number>,
  radius: number,
): string[] {
  const ids: string[] = [];
  nearOnScreen(grids, population, position, radius, (entity) => ids.push(entity.id));
  return ids;
}
