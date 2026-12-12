import { PrecipitationFieldComponent } from '../../components/environment/PrecipitationFieldComponent';
import { WeatherComponent } from '../../components/environment/WeatherComponent';
import { WindComponent } from '../../components/environment/WindComponent';
import { InstanceRenderComponent } from '../../components/rendering/InstanceRenderComponent';
import { MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import { SystemPriorities } from '../../constants/systemPriorities';
import { System } from '../../core/ecs/System';

/**
 * Shows as much of every precipitation field as the scene's weather asks: the field's share of its
 * records follows the intensity of its source (0..100), none while that weather is off; and
 * carries its instances on the scene's wind. The motion itself is the shader's.
 */
export class PrecipitationFieldSystem extends System {
  constructor() {
    super('PrecipitationFieldSystem', SystemPriorities.PRECIPITATION_FIELDS, 'render');
  }

  update(): void {
    const weather = this.world
      .getEntitiesWithComponents([WeatherComponent])[0]
      ?.tryGetComponent(WeatherComponent);
    const wind = this.world
      .getEntitiesWithComponents([WindComponent])[0]
      ?.tryGetComponent(WindComponent);
    for (const entity of this.world.getEntitiesWithComponents([
      PrecipitationFieldComponent,
      InstanceRenderComponent,
    ])) {
      const field = entity.getComponent<PrecipitationFieldComponent>(
        PrecipitationFieldComponent.componentName,
      );
      const intensity = weather?.snowing ? weather.snowIntensity : 0;
      const share = Math.min(Math.max(intensity / 100, 0), 1);
      const speed = (wind?.speed ?? 0) * field.unit;
      const render = entity.getComponent<InstanceRenderComponent>(
        InstanceRenderComponent.componentName,
      );
      for (const batch of render.batches) {
        const { records, precipitation } = batch;
        if (records.kind === 'static') {
          records.count = Math.round(share * (records.data.length / MESH_INSTANCE_FLOATS));
        }
        if (precipitation && wind) {
          precipitation.wind = [
            wind.direction[0] * speed,
            wind.direction[1] * speed,
            wind.direction[2] * speed,
          ];
        }
      }
    }
  }
}
