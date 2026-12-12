import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { PrecipitationFieldSystem } from './PrecipitationFieldSystem';
import { WeatherExposureSystem } from './WeatherExposureSystem';

export function environmentSystems(): SystemBundle {
  return systemBundle('environment', [new WeatherExposureSystem(), new PrecipitationFieldSystem()]);
}
