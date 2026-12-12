import { createGltfGrid } from '@renderer/geometry/gltfGrid';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS } from '@renderer/frame/types';
import type { ProceduralMaterial } from '@renderer/material/procedural';
import { beforeEach, describe, expect, it } from 'vitest';
import { WeatherComponent } from '../../../components/environment/WeatherComponent';
import { WindComponent } from '../../../components/environment/WindComponent';
import { InstanceRenderComponent } from '../../../components/rendering/InstanceRenderComponent';
import { World } from '../../../core/ecs/World';
import { createPrecipitationField } from '../../../entities/precipitationField';
import { PrecipitationFieldSystem } from '../PrecipitationFieldSystem';

const MATERIAL: ProceduralMaterial = {
  materialType: 'procedural',
  materialKey: 'test:snow',
  shape: 'snowflake',
  params: {},
  doubleSided: true,
};

describe('PrecipitationFieldSystem', () => {
  let world: World;
  let weather: WeatherComponent;
  let wind: WindComponent;
  let render: InstanceRenderComponent;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new PrecipitationFieldSystem());
    const environment = world.createEntity('object');
    weather = world.createComponent(WeatherComponent, {}) as WeatherComponent;
    wind = world.createComponent(WindComponent, {}) as WindComponent;
    environment.addComponent(weather);
    environment.addComponent(wind);
    world.addEntity(environment);
    const field = createPrecipitationField(world, {
      label: 'snow',
      source: 'snow',
      unit: 4,
      capacity: 200,
      geometryId: 'grid',
      geometryData: createGltfGrid(2, 2),
      material: MATERIAL,
      box: 10,
      size: [0.01, 0.02],
      fall: 1,
      sway: 0.2,
      spin: 1,
      seed: 3,
    });
    render = field.getComponent<InstanceRenderComponent>(InstanceRenderComponent.componentName);
  });

  it('lays every instance inside the box with an integer seed', () => {
    const { records } = render.batches[0];
    if (records.kind !== 'static') throw new Error('static records expected');
    for (let i = 0; i < 200; i++) {
      const offset = i * MESH_INSTANCE_FLOATS;
      for (const row of [MESH_INSTANCE.row0, MESH_INSTANCE.row1, MESH_INSTANCE.row2]) {
        const place = records.data[offset + row + 3];
        expect(place).toBeGreaterThanOrEqual(0);
        expect(place).toBeLessThan(40);
      }
      const seed = records.data[offset + MESH_INSTANCE.params];
      expect(Number.isInteger(seed)).toBe(true);
    }
    expect(render.batches[0].precipitation?.box).toBe(40);
  });

  it("shows the weather's share of the field, carried by its wind", async () => {
    const { records } = render.batches[0];
    if (records.kind !== 'static') throw new Error('static records expected');
    await world.updateRender(1 / 60);
    expect(records.count).toBe(0);

    weather.snowing = true;
    weather.snowIntensity = 50;
    wind.direction = [1, 0, 0];
    wind.speed = 2;
    await world.updateRender(1 / 60);
    expect(records.count).toBe(100);
    expect(render.batches[0].precipitation?.wind).toEqual([8, 0, 0]);

    weather.snowing = false;
    await world.updateRender(1 / 60);
    expect(records.count).toBe(0);
  });
});
