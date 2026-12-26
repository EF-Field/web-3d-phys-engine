import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { WeatherComponent } from '../../components/environment/WeatherComponent';
import { WeatherExposureComponent } from '../../components/environment/WeatherExposureComponent';
import { AnimEventsComponent } from '../../components/rendering/AnimEventsComponent';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

// The AnimationEvent that soaks a character: its float parameter is the intensity, and one at or
// below 0 ends the soak
const SET_WET_INTENSITY = 'SetWetIntensity';

/**
 * Runs every exposed character's wetness channels, then writes the intensities its draws carry this
 * frame (WeatherExposureComponent.effect):
 *
 * - `rain` follows the scene's rain: exposed at the weather's intensity while
 *   it rains, drying after it stops;
 * - `wetGlobal` follows the character's clips: a SetWetIntensity event
 *   this frame soaks it at the event's intensity, or ends the soak;
 * - `snow` follows the scene's snow as `rain` follows its rain, building up
 *   and melting on the snow curves;
 * - the weather preview, when set, replaces all of them (the character volume's preview).
 *
 * Sits where this frame's clip events exist. Without the WaterInteractSettings (weather data not
 * cooked) the channels have no curves to follow and stay dry. The channels step on the
 * presentation clock: a frozen shader clock (captures) freezes the wetness with it.
 */
export class WeatherExposureSystem extends System {
  constructor() {
    super('WeatherExposureSystem', SystemPriorities.WEATHER_EXPOSURE, 'render');
  }

  update(deltaTime: number): void {
    const weather = this.world.single(WeatherComponent);
    const settings = weather?.settings;
    const dt = sceneSettings.shaderClock === undefined ? deltaTime : 0;

    for (const entity of this.world.getEntitiesWithComponents([WeatherExposureComponent])) {
      const exposure = entity.getComponent<WeatherExposureComponent>(
        WeatherExposureComponent.componentName,
      );
      if (settings) {
        // The exposure ends once, when the rain stops: drying starts from that moment
        if (weather.raining || exposure.rainExposed) {
          exposure.rain.expose(weather.raining, weather.rainIntensity, settings);
          exposure.rainExposed = weather.raining;
        }
        for (const event of entity.tryGetComponent(AnimEventsComponent)?.fired ?? []) {
          if (event.functionName !== SET_WET_INTENSITY) continue;
          exposure.wetGlobal.expose(event.floatParameter > 0, event.floatParameter, settings);
        }
        exposure.rain.tick(dt, settings);
        exposure.wetGlobal.tick(dt, settings);
      }
      const snowSettings = weather?.snowSettings;
      if (snowSettings) {
        if (weather.snowing || exposure.snowExposed) {
          exposure.snow.expose(weather.snowing, weather.snowIntensity, snowSettings);
          exposure.snowExposed = weather.snowing;
        }
        exposure.snow.tick(dt, snowSettings);
      }

      const effect = exposure.effect;
      const preview = weather?.preview;
      if (preview) {
        Object.assign(effect, preview);
      } else {
        effect.rain = exposure.rain.value;
        effect.wet = 0;
        effect.wetGlobal = exposure.wetGlobal.value;
        effect.snow = exposure.snow.value;
        effect.waterlineY = 0;
      }
    }
  }
}
