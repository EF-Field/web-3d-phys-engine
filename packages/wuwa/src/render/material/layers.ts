import type { WuwaPresetMaterial } from '../../formats/preset';
import type { WuwaShaderVariant, WuwaTextureSlot } from './descriptor';
import { type WuwaMaskChannel, wuwaMaskChannel } from './effectMask';
import type { WuwaParamValues } from './params';

// The optional layers of the toon bases (shaders/lighting/wuwa_layers.wgsl, wuwa_starry_sky.wgsl):
// which of them a material draws, the textures they bind and the values the cook does not name.

type LayerTexture = 'Second_RGB' | 'R_Noise_A_Mask';

// The effect layers' two textures sit in slots the variant has no other use for: a slot of their
// own each would pass the 16 textures a WebGPU shader stage is sure to have
const EFFECT_SLOTS: Readonly<
  Partial<Record<WuwaShaderVariant, Readonly<Record<LayerTexture, WuwaTextureSlot>>>>
> = {
  common: { Second_RGB: 'height_light_tex', R_Noise_A_Mask: 'region_tex' },
  common_v2: { Second_RGB: 'height_light_tex', R_Noise_A_Mask: 'mask_tex' },
  hair_v2: { Second_RGB: 'normal_tex', R_Noise_A_Mask: 'fur_tex' },
};

/** The slots a variant reads the effect layers' textures from; undefined where it has none. */
export function wuwaEffectSlots(
  variant: WuwaShaderVariant,
): Readonly<Record<LayerTexture, WuwaTextureSlot>> | undefined {
  return EFFECT_SLOTS[variant];
}

const SPARKLE_VARIANTS: ReadonlySet<WuwaShaderVariant> = new Set(['common_v2', 'hair_v2', 'face']);

export interface WuwaLayers {
  effect: boolean;
  second: boolean;
  sparkle: boolean;
  starrySky: boolean;
  furRelief: boolean;
}

const NO_LAYERS: WuwaLayers = {
  effect: false,
  second: false,
  sparkle: false,
  starrySky: false,
  furRelief: false,
};

/** The layers a material draws. */
export function wuwaLayersOf(material: WuwaPresetMaterial, variant: WuwaShaderVariant): WuwaLayers {
  const on = (key: string) => material.keywords?.includes(key) ?? false;
  if (!['common', 'common_v2', 'hair_v2', 'face'].includes(variant)) return NO_LAYERS;

  // Hair whose normal map or fur fills the slots has no room for the layers
  const room = variant !== 'hair_v2' || (!on('UseNormalMap') && !on('UseFurry'));
  const second = on('UseSecond');
  const effect = on('UseEffectMaterial') && variant in EFFECT_SLOTS && room;
  const sparkle = on('UseSparkle') && SPARKLE_VARIANTS.has(variant);
  const starrySky = on('UseStarrySky') && material.shader === 'M_Char_Com_Special';

  return {
    effect,
    second: effect && second,
    sparkle,
    starrySky,
    // Its flow map sits in the noise's slot, and its height map in the second pattern's where the
    // strand mask of fur cards holds fur_tex
    furRelief:
      on('UseFurryParallax') &&
      (variant === 'common' || variant === 'common_v2') &&
      !sparkle &&
      !starrySky &&
      !(on('UseFurry') && effect && second),
  };
}

/** The UE texture each slot takes for the layers a material draws, over the slot's usual one. */
export function wuwaLayerTextures(
  material: WuwaPresetMaterial,
  variant: WuwaShaderVariant,
): Partial<Record<WuwaTextureSlot, string>> {
  const layers = wuwaLayersOf(material, variant);
  const textures: Partial<Record<WuwaTextureSlot, string>> = {};
  const slots = EFFECT_SLOTS[variant];
  if (layers.effect && slots) {
    textures[slots.R_Noise_A_Mask] = 'R_Noise_A_Mask';
    if (layers.second) textures[slots.Second_RGB] = 'Second_RGB';
  }
  if (layers.sparkle || layers.starrySky) textures.sparkle_tex = 'CommonNoiseMap';
  if (layers.furRelief) {
    const cards = material.keywords?.includes('UseFurry') ?? false;
    textures[cards ? 'height_light_tex' : 'fur_tex'] = 'HeightMap';
    textures.sparkle_tex = 'FlowmapMap';
  }
  return textures;
}

const CHANNEL_WEIGHTS: Record<WuwaMaskChannel, readonly number[]> = {
  r: [1, 0, 0, 0],
  g: [0, 1, 0, 0],
  b: [0, 0, 1, 0],
  a: [0, 0, 0, 1],
  rgb: [0, 0, 0, 0],
};

/** The layers' params the cook does not name (the `derived` ones of WUWA_MATERIAL_PARAMS). */
export function wuwaLayerParams(
  material: WuwaPresetMaterial,
  variant: WuwaShaderVariant,
): WuwaParamValues {
  const layers = wuwaLayersOf(material, variant);
  const on = (key: string) => material.keywords?.includes(key) ?? false;
  const channel = wuwaMaskChannel(material.source);
  const params: WuwaParamValues = {
    use_effect_layers: layers.effect ? 1 : 0,
    use_second: layers.second ? 1 : 0,
    use_sparkle: layers.sparkle ? 1 : 0,
    use_starry_sky: layers.starrySky ? 1 : 0,
    use_fur_relief: layers.furRelief ? 1 : 0,
    effect_mask_channel: on('UseVectorMaskChannel')
      ? (material.colors.EffectMaskChannel_Vector ?? CHANNEL_WEIGHTS.r)
      : CHANNEL_WEIGHTS[channel],
    sparkle_mask_uv2: on('LegacyMode') ? (material.floats.SparkleMaskUseUV2 ?? 0) : 0,
    effect_mask_split: channel === 'rgb' && !on('UseVectorMaskChannel') ? 1 : 0,
  };
  if (variant !== 'common') Object.assign(params, withoutSecondUv(material));
  if (material.shader === 'M_Char_Com_Special') Object.assign(params, specialParams(material));
  return params;
}

const UV_SELECTIONS = {
  second_uv_select: 'SecondTex_UVSwitch',
  noise_uv_select: 'Noise_UVSwitch',
  sparkle_uv: 'Sparkle_UV_Switch',
} as const;

// M_CharV2_Com's shaders skip the y of their UV switches, which M_Char_Com's read as UV1
function withoutSecondUv({ colors }: WuwaPresetMaterial): WuwaParamValues {
  const params: WuwaParamValues = {};
  for (const [field, parameter] of Object.entries(UV_SELECTIONS)) {
    const selection = colors[parameter];
    if (selection) params[field] = [selection[0], 0, selection[2], selection[3]];
  }
  return params;
}

// Where M_Char_Com_Special's compiled base passes differ from M_Char_Com's: no emission mask;
// metal, roughness and the PBR rate from scalars unless 使用PBRMask is on; the painted shade's edge
// fixed but with UseToonPlus
function specialParams(material: WuwaPresetMaterial): WuwaParamValues {
  const { floats, keywords } = material;
  const params: WuwaParamValues = { special: 1 };
  if (!keywords?.includes('UseToonPlus')) params.solid_shadow_width = 0.1;
  if (!keywords?.includes('使用PBRMask')) {
    params.surface_scalars = [1, floats.Roughness ?? 0, floats.Metalllic ?? 1, 0];
    params.pbr_rate = floats.PBRRate ?? 1;
  }
  return params;
}
