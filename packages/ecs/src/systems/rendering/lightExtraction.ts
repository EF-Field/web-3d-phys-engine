import { mat3, mat4, vec3 } from 'gl-matrix';
import { LightData, LightType } from '@renderer/frame/types';
import { Transform3DComponent } from '../../components/physics/Transform3DComponent';
import { HGRPLightComponent } from '../../components/rendering/HGRPLightComponent';
import { LightSource3DComponent } from '../../components/rendering/LightSource3DComponent';
import type { World } from '../../core/ecs/World';
import { isDrawn } from './visibility';

const rotation = mat3.create();
const scratchWorld = mat4.create();

/**
 * The frame's lights: every enabled light entity that is on (weight above 0) and drawn, its
 * position and direction taken through its world transform.
 */
export function extractLights(world: World): LightData[] {
  const lights: LightData[] = [];
  for (const entity of world.getEntitiesWithComponents([
    LightSource3DComponent,
    Transform3DComponent,
  ])) {
    const light = entity.getComponent<LightSource3DComponent>(LightSource3DComponent.componentName);
    if (!light.enabled || light.weight <= 0 || light.type === LightType.AMBIENT) continue;
    if (!isDrawn(world, entity)) continue;
    const matrix = entity
      .getComponent<Transform3DComponent>(Transform3DComponent.componentName)
      .getWorldMatrix(scratchWorld);
    const hgrp = entity.tryGetComponent(HGRPLightComponent);
    const base = {
      color: light.color,
      intensity: light.intensity,
      weight: light.weight,
      castShadow: light.castShadows,
      lightsScenery: light.lightsScenery,
      hgrp: hgrp && {
        nprType: hgrp.nprType,
        nprParams: hgrp.nprParams,
        falloffExponent: hgrp.falloffExponent,
        specularIntensity: hgrp.specularIntensity,
      },
    };
    const position = mat4.getTranslation(vec3.create(), matrix);
    const direction = vec3.transformMat3(
      vec3.create(),
      light.direction,
      mat3.fromMat4(rotation, matrix),
    );
    vec3.normalize(direction, direction);
    switch (light.type) {
      case LightType.DIRECTIONAL:
        lights.push({ ...base, type: LightType.DIRECTIONAL, direction });
        break;
      case LightType.POINT:
        lights.push({ ...base, type: LightType.POINT, position, range: light.range });
        break;
      case LightType.SPOT:
        lights.push({
          ...base,
          type: LightType.SPOT,
          position,
          direction,
          innerCone: light.innerConeAngle,
          outerCone: light.outerConeAngle,
          range: light.range,
        });
        break;
    }
  }
  return lights;
}
