import { systemBundle, type SystemBundle } from '../../core/ecs/SystemBundle';
import { DriftFieldSystem } from './DriftFieldSystem';
import { WeatherExposureSystem } from './WeatherExposureSystem';

export function environmentSystems(): SystemBundle {
  return systemBundle('environment', [new WeatherExposureSystem(), new DriftFieldSystem()]);
}
