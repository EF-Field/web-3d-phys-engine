import { LightData, LightType, PointLightData, SpotLightData } from '../../frame/types';
import type { MaterialFamilies } from '../core/materialFamily';

// The punctual light buffer of the shading frame group (binding 3): the frame's point and spot
// lights (FrameData.scene.lights) a material family shades with, then those that light the
// scenery (LightData.lightsScenery; lighting/default_lit.wgsl). One that does both is in it twice,
// each record under its reader's own scale. Positions are world space, and
// the buffer holds every light at once, each rejected by its own range. A record's first three
// rows are the light (core/uniforms.wgsl PunctualLight); its two shading rows are written by the
// family that takes the light (FamilyLightHooks), and only that family's shaders read them.

// vec4s per light in the storage buffer; see packSceneLights for the field order.
const LIGHT_VEC4S = 5;
export const SCENE_LIGHT_FLOATS = LIGHT_VEC4S * 4;
export const SCENE_LIGHT_BYTE_SIZE = SCENE_LIGHT_FLOATS * 4;
// Where a record's shading rows start, in floats
const SHADING_OFFSET = 12;

// The buffer is allocated once at this size: a roster of six characters is around 300 lights.
export const SCENE_LIGHT_CAPACITY = 512;

export interface SceneLightCounts {
  // Those a family takes, from the start of the buffer (SceneLighting.env_params.w)
  family: number;
  // Those of the scenery, after them (SceneLighting.frame_params.w)
  scenery: number;
}

// Writes the frame's lights into `out`, the families' first, and returns how many of each.
export function packSceneLights(
  out: Float32Array,
  lights: readonly LightData[],
  families: MaterialFamilies,
): SceneLightCounts {
  let count = 0;
  for (const light of lights) {
    if (count >= SCENE_LIGHT_CAPACITY || light.type === LightType.DIRECTIONAL) continue;
    const taken = families.takeLight(light);
    if (!taken) continue;
    const at = count * SCENE_LIGHT_FLOATS;
    count++;
    packLight(out, at, light, taken.scale);
    taken.hooks.packShading(light, out, at + SHADING_OFFSET);
  }
  const family = count;
  for (const light of lights) {
    if (count >= SCENE_LIGHT_CAPACITY || light.type === LightType.DIRECTIONAL) continue;
    if (!light.lightsScenery) continue;
    const at = count * SCENE_LIGHT_FLOATS;
    count++;
    packLight(out, at, light, 1);
    out.fill(0, at + SHADING_OFFSET, at + SCENE_LIGHT_FLOATS);
  }
  return { family, scenery: count - family };
}

function packLight(
  out: Float32Array,
  at: number,
  light: PointLightData | SpotLightData,
  scale: number,
): void {
  const radiance = light.intensity * light.weight * scale;
  out[at + 0] = light.position[0];
  out[at + 1] = light.position[1];
  out[at + 2] = light.position[2];
  out[at + 3] = light.range;
  out[at + 4] = light.color[0] * radiance;
  out[at + 5] = light.color[1] * radiance;
  out[at + 6] = light.color[2] * radiance;
  if (light.type === LightType.SPOT) {
    const cosOuter = Math.cos((light.outerCone * Math.PI) / 360);
    const cosInner = Math.cos((light.innerCone * Math.PI) / 360);
    out[at + 7] = 1 / Math.max(cosInner - cosOuter, 1e-4);
    out[at + 8] = light.direction[0];
    out[at + 9] = light.direction[1];
    out[at + 10] = light.direction[2];
    out[at + 11] = cosOuter;
  } else {
    out.fill(0, at + 7, at + 12);
  }
}
