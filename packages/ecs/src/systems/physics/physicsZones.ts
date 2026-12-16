import { Physics } from '@physics';
import {
  type PhysicsLevel,
  PhysicsZoneComponent,
} from '../../components/physics/PhysicsZoneComponent';
import type { World } from '../../core/ecs/World';
import type { AirFlowGrid } from './airFlow';

/**
 * A place worked out at `level` (PhysicsZoneComponent) as it lies now, world units: a volume or
 * everywhere. The highest of the zones a point lies in holds.
 */
export interface PlacedZone {
  level: PhysicsLevel;
  region: Physics.Volume.Shape | 'everywhere';
  priority: number;
}

/**
 * The world's zones as they lie now, highest first. A zone over the air's grid lies where `grid`
 * lies now; a simulated zone needs the simulated air (`grid`), and without it holds nowhere.
 */
export function placedZones(world: World, grid: AirFlowGrid | undefined): PlacedZone[] {
  const zones: PlacedZone[] = [];
  for (const entity of world.getEntitiesWithComponents([PhysicsZoneComponent])) {
    const zone = entity.getComponent<PhysicsZoneComponent>(PhysicsZoneComponent.componentName);
    if (zone.level === 'simulated' && !grid) continue;
    let region: PlacedZone['region'];
    if (zone.region === 'airGrid') {
      if (!grid) continue;
      const side = grid.cellSize * grid.unit;
      const size: Physics.Vec3 = [grid.nx * side, grid.ny * side, grid.nz * side];
      region = {
        kind: 'box',
        center: [
          grid.origin[0] + size[0] / 2,
          grid.origin[1] + size[1] / 2,
          grid.origin[2] + size[2] / 2,
        ],
        size,
      };
    } else {
      region = zone.region;
    }
    zones.push({ level: zone.level, region, priority: zone.priority });
  }
  return zones.sort((a, b) => b.priority - a.priority);
}

/** The level `point` (world units) is worked out at among `zones` (highest first): simple outside every one. */
export function levelAt(zones: readonly PlacedZone[], point: ArrayLike<number>): PhysicsLevel {
  for (const zone of zones) {
    if (zone.region !== 'everywhere' && !Physics.Volume.contains(zone.region, point)) continue;
    return zone.level;
  }
  return 'simple';
}

/**
 * The level of the zone `point` (world units) is in, over or under: what stands there reaches out of
 * a zone as high as the air worth simulating, or hovers over it, and is no less there.
 */
export function levelOver(zones: readonly PlacedZone[], point: ArrayLike<number>): PhysicsLevel {
  for (const { level, region } of zones) {
    if (region !== 'everywhere') {
      const [low, high] = Physics.Volume.bounds(region);
      const middle = (low[1] + high[1]) / 2;
      if (!Physics.Volume.contains(region, [point[0], middle, point[2]])) continue;
    }
    return level;
  }
  return 'simple';
}
