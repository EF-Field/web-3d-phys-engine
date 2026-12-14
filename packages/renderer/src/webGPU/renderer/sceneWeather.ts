// The engine globals the HGRP character weather shading reads (lighting/hgrp_weather.wgsl):
// the four character rain textures, the snow texture and their triplanar tiling, from the
// client's rain presetting (HGRainPresettingAsset.rainCommonPreSettingParam), cooked into
// `_global/weather.json`. How wet each character is travels per draw
// (RenderData.environmentEffect), not here.

// The character rain textures in the order they are layered into one array texture (group 3
// binding 11): cloth drops (xy normal, z drop mask, w spread threshold), cloth streaks
// (xy normal, z mask, w flow modulation), the face's drip and droplet maps.
export const CHARACTER_RAIN_TEXTURE_LAYERS = [
  'rainDrop',
  'rainStreak',
  'faceDrip',
  'faceDroplet',
] as const;

export type CharacterRainTextureLayer = (typeof CHARACTER_RAIN_TEXTURE_LAYERS)[number];

// Linear data, all of one size (the array texture's layers share it)
export type CharacterRainTextures = Record<CharacterRainTextureLayer, ImageData>;

export const sceneWeather = {
  // Until a stage sets them the layers are neutral (flat normal, no mask): the procedural drops
  // still show, the textured ones do not
  rainTextures: undefined as CharacterRainTextures | undefined,
  // _CharacterSnowEffectTex, linear; neutral until a stage sets it
  snowTexture: undefined as ImageData | undefined,
  // characterRainTextureTiling: object-space units to texture repeats
  textureTiling: 2.25,
};
