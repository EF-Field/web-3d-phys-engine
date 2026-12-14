import { Physics } from '@physics';
import { HeatFieldComponent } from '@ecs/components/physics/HeatFieldComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import type { World } from '@ecs/core/ecs/World';
import { heatFieldActs, heatFieldRegion } from '@ecs/entities/areaEffects/heatField';
import type { Source } from '../core/step';

export type BathSource = Extract<Source, { kind: 'bath' }>;

/** Heat laid in the scene (HeatFieldComponent) as it acts now: where, world units, and as what. */
export interface ActingHeat {
  region: Physics.Volume.Shape;
  low: Physics.Vec3;
  high: Physics.Vec3;
  source: BathSource;
}

/** The heat acting in the scene now. */
export function actingHeat(world: World): ActingHeat[] {
  const heats: ActingHeat[] = [];
  for (const entity of world.getEntitiesWithComponents([
    HeatFieldComponent,
    Transform3DComponent,
  ])) {
    if (!heatFieldActs(entity)) continue;
    const field = entity.getComponent<HeatFieldComponent>(HeatFieldComponent.componentName);
    const region = heatFieldRegion(entity);
    const [low, high] = Physics.Volume.bounds(region);
    heats.push({
      region,
      low,
      high,
      source: { kind: 'bath', temperature: field.temperature, conductance: field.conductance },
    });
  }
  return heats;
}

/** Whether the point `at` (world units) lies in the heat. */
export function heatReaches(heat: ActingHeat, at: Physics.Vec3): boolean {
  const { low, high } = heat;
  for (let k = 0; k < 3; k++) if (at[k] < low[k] || at[k] > high[k]) return false;
  return Physics.Volume.contains(heat.region, at);
}
