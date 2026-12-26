import { WeatherComponent } from '@ecs/components/environment/WeatherComponent';
import { WindComponent } from '@ecs/components/environment/WindComponent';
import { World } from '@ecs/core/ecs/World';
import { installHGRPPrecipitationFields } from './precipitationFields';
import { installHGRPLeafFall } from './leafFall';
import {
  CHARACTER_RAIN_TEXTURE_LAYERS,
  type CharacterRainTextures,
  sceneWeather,
} from '@renderer/webGPU/renderer/sceneWeather';
import { type ByteSource, readJson } from '@renderer/assets/download';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import type { HGRPAssetSet } from '@hgrp/assets/assetSet';
import {
  HGRP_WEATHER_PATH as WEATHER_PATH,
  type HGRPWeatherData,
  hgrpRainWetness,
  hgrpSnowWetness,
} from '@hgrp/formats/weather';

// The asset set the weather data and its textures are read from
let source: HGRPAssetSet | undefined;
let loaded: Promise<void> = Promise.resolve();

export function setHGRPWeatherSource(assets: HGRPAssetSet): void {
  source = assets;
}

/** The scene's weather: whether it rains on the characters, how hard, the preview override. */
export function hgrpWeather(world: World): WeatherComponent | undefined {
  return world
    .getEntitiesWithComponents([WeatherComponent])[0]
    ?.getComponent<WeatherComponent>(WeatherComponent.componentName);
}

/** The scene's wind, on the weather entity: what the cloth chains drift in. */
export function hgrpWind(world: World): WindComponent | undefined {
  return world
    .getEntitiesWithComponents([WindComponent])[0]
    ?.getComponent<WindComponent>(WindComponent.componentName);
}

async function decodeTexture(texture: ByteSource): Promise<ImageData> {
  // The maps are data (normals, masks, thresholds): decoded as authored
  return AssetLoader.decodeImage(await texture.read());
}

/** Settles once the weather data and the rain textures are in (or failed to load). */
export function hgrpWeatherLoaded(): Promise<void> {
  return loaded;
}

/**
 * The scene's weather entity, with the WaterInteractSettings once the asset set is open and its
 * cooked weather data read, and the character rain textures handed to the renderer. Without cooked weather data
 * the entity has no settings: the clips' soak events and the rain wet nothing, and only the
 * preview shows the shading.
 */
export function installHGRPWeather(world: World, opened: Promise<void>): void {
  const entity = world.createEntity('object');
  entity.setLabel('weather');
  const weather = world.createComponent(WeatherComponent, {}) as WeatherComponent;
  entity.addComponent(weather);
  entity.addComponent(world.createComponent(WindComponent, {}));
  world.addEntity(entity);
  installHGRPPrecipitationFields(world);
  installHGRPLeafFall(world);
  // A set that does not open is the boot's to report
  loaded = opened.then(
    () => loadWeather(weather),
    () => undefined,
  );
}

async function loadWeather(weather: WeatherComponent): Promise<void> {
  const assets = source;
  const file = assets?.file(WEATHER_PATH);
  if (!assets || !file) {
    console.warn(`[hgrp] ${WEATHER_PATH} is not in the asset manifest: characters stay dry`);
    return;
  }
  try {
    const data = await readJson<HGRPWeatherData>(file);
    weather.settings = hgrpRainWetness(data);
    weather.snowSettings = hgrpSnowWetness(data);
    sceneWeather.textureTiling = data.characterRainTextureTiling;
    const texture = (key: keyof HGRPWeatherData['textures']) => {
      const textureFile = assets.file(data.textures[key]);
      if (!textureFile) throw new Error(`${data.textures[key]} is not in the asset manifest`);
      return decodeTexture(textureFile);
    };
    const [snow, ...images] = await Promise.all([
      texture('snow'),
      ...CHARACTER_RAIN_TEXTURE_LAYERS.map(texture),
    ]);
    sceneWeather.snowTexture = snow;
    sceneWeather.rainTextures = Object.fromEntries(
      CHARACTER_RAIN_TEXTURE_LAYERS.map((layer, i) => [layer, images[i]]),
    ) as CharacterRainTextures;
  } catch (error) {
    console.warn('[hgrp] weather data not loaded', error);
  }
}
