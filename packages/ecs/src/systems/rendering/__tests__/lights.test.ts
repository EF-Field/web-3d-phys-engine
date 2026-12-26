import {
  type FamilyLightData,
  LightType,
  type PointLightData,
  type SpotLightData,
} from '@renderer/frame/types';
import { mat4 } from 'gl-matrix';
import { beforeEach, describe, expect, it } from 'vitest';
import { Transform3DComponent } from '../../../components/physics/Transform3DComponent';
import { LightFamilyDataComponent } from '../../../components/rendering/LightFamilyDataComponent';
import { LightGroupsComponent } from '../../../components/rendering/LightGroupsComponent';
import { LightSource3DComponent } from '../../../components/rendering/LightSource3DComponent';
import { SocketComponent } from '../../../components/rendering/SocketComponent';
import { VisibilityParentComponent } from '../../../components/rendering/VisibilityParentComponent';
import { MeshRenderComponent } from '../../../components/rendering/render/MeshRenderComponent';
import { Entity } from '../../../core/ecs/Entity';
import { World } from '../../../core/ecs/World';
import { SocketSystem } from '../../animation/SocketSystem';
import { LightGroupSystem } from '../LightGroupSystem';
import { extractLights } from '../lightExtraction';

describe('light entities', () => {
  let world: World;

  beforeEach(() => {
    (World as unknown as { instance: World | null }).instance = null;
    world = new World();
    world.addSystem(new SocketSystem());
    world.addSystem(new LightGroupSystem());
  });

  // A host standing at (10, 0, 0), turned 90 degrees about y
  function addHost(): Entity {
    const host = world.createEntity('object');
    host.addComponent(
      world.createComponent(Transform3DComponent, {
        position: [10, 0, 0],
        rotation: [0, Math.PI / 2, 0],
      }),
    );
    host.addComponent(world.createComponent(MeshRenderComponent, { visible: true }));
    world.addEntity(host);
    return host;
  }

  function addLight(host: Entity, type: LightType): Entity {
    const light = world.createEntity('object');
    light.addComponent(world.createComponent(Transform3DComponent, { position: [0, 1, 2] }));
    light.addComponent(
      world.createComponent(SocketComponent, { host: host.id, local: mat4.create() }),
    );
    light.addComponent(world.createComponent(VisibilityParentComponent, { parent: host.id }));
    light.addComponent(
      world.createComponent(LightSource3DComponent, {
        type,
        color: [1, 0.5, 0.25],
        intensity: 2,
        range: 3,
        direction: [0, 0, 1],
        innerConeAngle: 20,
        outerConeAngle: 40,
      }),
    );
    world.addEntity(light);
    return light;
  }

  function round(values: ArrayLike<number>): number[] {
    return Array.from(values).map((v) => +v.toFixed(5) + 0);
  }

  it("places a light on its host's model origin and extracts it in world space", async () => {
    const host = addHost();
    const light = addLight(host, LightType.SPOT);
    light.addComponent(
      world.createComponent(LightFamilyDataComponent, {
        // A family's field, whatever it is, rides the light as it is
        data: { family: { nprType: 1 } } as unknown as Partial<FamilyLightData>,
      }),
    );
    await world.updateRender(1 / 60);
    const [spot] = extractLights(world) as SpotLightData[];
    // Model (0, 1, 2) turned 90 degrees about y is (2, 1, 0), then moved to the host
    expect(round(spot.position)).toEqual([12, 1, 0]);
    expect(round(spot.direction)).toEqual([1, 0, 0]);
    expect(spot).toMatchObject({ range: 3, innerCone: 20, outerCone: 40, weight: 1 });
    expect(spot).toMatchObject({ family: { nprType: 1 } });
  });

  it('is drawn with its host', async () => {
    const host = addHost();
    addLight(host, LightType.POINT);
    await world.updateRender(1 / 60);
    expect(extractLights(world)).toHaveLength(1);
    host.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName).visible = false;
    expect(extractLights(world)).toHaveLength(0);
  });

  it('cross-fades light groups through the member weights', async () => {
    const host = addHost();
    const a = addLight(host, LightType.POINT);
    const b = addLight(host, LightType.POINT);
    const always = addLight(host, LightType.POINT);
    const groups = world.createComponent(LightGroupsComponent, {
      groups: new Map([
        ['a', [{ light: a.id, faded: true }]],
        [
          'b',
          [
            { light: b.id, faded: true },
            { light: always.id, faded: false },
          ],
        ],
      ]),
      target: 'a',
      fadeSeconds: 1,
    }) as LightGroupsComponent;
    host.addComponent(groups);
    const weight = (light: Entity) =>
      light.getComponent<LightSource3DComponent>(LightSource3DComponent.componentName).weight;

    await world.updateRender(0.25);
    expect([weight(a), weight(b), weight(always)]).toEqual([1, 0, 0]);
    expect(extractLights(world)).toHaveLength(1);

    groups.light('b');
    await world.updateRender(0.25);
    expect([weight(a), weight(b), weight(always)]).toEqual([0.75, 0.25, 1]);
    const [first] = extractLights(world) as PointLightData[];
    expect(first.weight).toBe(0.75);

    await world.updateRender(1);
    expect([weight(a), weight(b), weight(always)]).toEqual([0, 1, 1]);

    groups.light('a', { fade: false });
    await world.updateRender(0);
    expect([weight(a), weight(b), weight(always)]).toEqual([1, 0, 0]);
  });

  it('lights the group of a screen, and none for a screen without one', () => {
    const groups = world.createComponent(LightGroupsComponent, {
      groups: new Map([['day', []]]),
      fadeSeconds: 1,
      screens: { main: 'day' },
    }) as LightGroupsComponent;
    groups.lightScreen('main', { fade: false });
    expect(groups.target).toBe('day');
    expect(groups.alpha.get('day')).toBe(1);
    groups.lightScreen('gacha');
    expect(groups.target).toBeUndefined();
  });
});
