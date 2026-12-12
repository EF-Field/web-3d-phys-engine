import type { World } from '@ecs/core/ecs/World';
import { createPrecipitationField } from '@ecs/entities/precipitationField';
import { createGltfGrid } from '@renderer/geometry/gltfGrid';
import { hgrpStage } from './characters';
import { hgrpSnowLook } from './proceduralLooks';

// What falls about the camera while it snows: procedural snowflakes

/** The scene's snow, shown as the weather's snowing asks. */
export function installHGRPPrecipitationFields(world: World): void {
  const unit = hgrpStage.globalScale;
  createPrecipitationField(world, {
    label: 'snowfall',
    source: 'snow',
    unit,
    capacity: 12000,
    geometryId: 'procedural:grid:2x2',
    geometryData: createGltfGrid(2, 2),
    material: hgrpSnowLook('hgrp-precipitation:snow'),
    box: 10,
    size: [0.015, 0.03],
    fall: 0.9,
    sway: 0.25,
    spin: 1.5,
    ground: { y: hgrpStage.groundY, linger: 6 },
    seed: 7,
  });
}
