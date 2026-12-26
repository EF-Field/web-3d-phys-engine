import type { LightData } from '@renderer/frame/types';
import { LightType } from '@renderer/frame/types';
import type { FamilyLightHooks } from '@renderer/webGPU/core/materialFamily';
import type { HGRPLightRigSettings } from './settings';

// The punctual lights the HGRP character shading reads: the frame's lights that carry shading
// inputs (LightData.shading) — the asset set's per-character Character Info lights
// (`lighting.json`, 41-67 per character), a scene's and an effect's lights — which the shading
// walks as `_LightDataBuffer_PunctualLightData` (hgrp-shading-model §1.11).
//
// `type` selects which of the four character-light formulas applies (`m_lightNPRType`), and
// `params` is that type's parameter row — the light's `m_lightNPRData`, whose meaning per type was
// pinned against the named HGRP fields over the whole roster:
//
//   0 diffuse  (contrast, autoLimit, -, -)          wrap floor, blowout normalization
//   1 ramp     (rampBias, -, -, -)                  n.l bias, no fill floor
//   2 specular (maxRoughness, roughnessBias, metalOnly, -)   adds a highlight only
//   3 rim      (rimWidth, albedoAlpha, -, -)        a rim ring, no specular
//   4 fog      (fogAlpha, falloffFactor, directional, rampBias)  lerps the pixel to its color
//   16         skipped by the character shader entirely (the scene's floor light)
//
// `falloffExponent` is the data's `m_falloffExponent`: < 0 selects the URP curve
// 1/(d^2+1) x (1 - (d/r)^4)^2, >= 0 the exponential (1 - (d/r)^2)^exponent. The range is in the
// assets' metres, as authored: the shading converts the world distance into that space through
// the draw's own model scale, like every other HGRP length.

const NPR_TYPE_FOG = 4;

function typeEnabled(rig: HGRPLightRigSettings, type: number): boolean {
  const { types } = rig;
  switch (type) {
    case 0:
      return types.diffuse;
    case 1:
      return types.ramp;
    case 2:
      return types.specular;
    case 3:
      return types.rim;
    case 4:
      return types.fog;
    default:
      return false;
  }
}

// Whether the shading takes the light, under the rig's current switches
function takes(rig: HGRPLightRigSettings, light: LightData): boolean {
  return (
    rig.enabled &&
    light.shading !== undefined &&
    light.type !== LightType.DIRECTIONAL &&
    typeEnabled(rig, light.shading.type)
  );
}

/** How many of `lights` the rig feeds the shading, before the light buffer's capacity. */
export function countHGRPLights(rig: HGRPLightRigSettings, lights: readonly LightData[]): number {
  let count = 0;
  for (const light of lights) if (takes(rig, light)) count++;
  return count;
}

/**
 * The HGRP family's lights. Its shading rows: (falloff exponent, npr type, specular multiplier,
 * unused) and the type's parameter row, read by lighting/hgrp_punctual.wgsl. A group fade
 * (`weight`) scales the color and, as the authored light group does, a fog light's fog alpha.
 */
export function hgrpLightHooks(rig: HGRPLightRigSettings): FamilyLightHooks {
  return {
    lightScale: (light) => (takes(rig, light) ? rig.intensityScale : undefined),
    packShading: (light, out, at) => {
      const shading = light.shading!;
      out[at + 0] = shading.falloffExponent;
      out[at + 1] = shading.type;
      out[at + 2] = shading.specularIntensity;
      out[at + 3] = 0;
      out[at + 4] =
        shading.type === NPR_TYPE_FOG ? shading.params[0] * light.weight : shading.params[0];
      out[at + 5] = shading.params[1];
      out[at + 6] = shading.params[2];
      out[at + 7] = shading.params[3];
    },
  };
}
