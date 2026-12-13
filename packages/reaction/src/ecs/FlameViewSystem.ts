import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { Entity } from '@ecs/core/ecs/Entity';
import { System } from '@ecs/core/ecs/System';
import { rgba } from '@ecs/utils/color';
import { flameEmissivity, flameReach } from '../core/flame';
import { flameVolume } from '../render/flameVolume';
import { FLAME_VOLUME_SHADER_ID } from '../render/library';
import { PROP_ROW } from '../world/props';
import { FlameViewComponent } from './FlameViewComponent';
import { ReactionMediumComponent } from './ReactionMediumComponent';
import { ReactivePropsComponent } from './ReactivePropsComponent';

// m: props burning within one cell of the ground this wide burn as one fire
const FIRE_CELL = 0.25;
const CELL_OFFSET = 32768;

// The props burning in one cell, as one fire
interface Fire {
  key: number;
  // W, and the same times where each burns (m) and how hot (K)
  power: number;
  x: number;
  z: number;
  temperature: number;
  // m: the lowest of them
  foot: number;
  // m² of surface burning
  area: number;
}

/**
 * Draws the flames over the burning props (the reacting props of ReactivePropsComponent, as they last
 * reported): the props burning in cells
 * of the ground that touch stand under one fire, flames whose feet meet being one flame, as high as a fire of their power together over
 * their surface together, as hot as they are by their power, drawn as a flame volume
 * (flameVolume) in a box of its own (FlameViewComponent). The boxes are kept for the fires to
 * come and go with the system.
 */
export class FlameViewSystem extends System {
  static readonly systemName = 'FlameViewSystem';

  constructor() {
    super(FlameViewSystem.systemName, SystemPriorities.FLAME_VIEW, 'render');
  }

  update(): void {
    const scene = this.world
      .getEntitiesWithComponents([ReactionMediumComponent])[0]
      ?.tryGetComponent(ReactionMediumComponent);
    const views = this.world.getEntitiesWithComponents([FlameViewComponent]) as Entity[];
    const fires = scene ? [...this.fires().values()] : [];
    // Coarse probe: nothing burns and nothing is drawn
    if (fires.length === 0 && views.length === 0) return;
    fires.sort((a, b) => a.key - b.key);
    const shown = [...views];
    while (shown.length < fires.length) shown.push(this.createView());
    shown.forEach((view, k) => {
      const transform = view.getComponent<Transform3DComponent>(Transform3DComponent.componentName);
      const fire = fires[k];
      const reach = fire && flameReach(fire.area, fire.power);
      if (!scene || !fire || !reach || !(reach.height > 0)) {
        transform.setScale([1e-4, 1e-4, 1e-4]);
        return;
      }
      const { unit, offset } = scene.placement;
      const volume = flameVolume(
        {
          height: reach.height,
          temperature: fire.temperature / fire.power,
          emissivity: flameEmissivity(scene.rules, reach.diameter),
        },
        reach.diameter * unit,
        unit,
        0,
        fire.key % 997,
      );
      transform.setScale(volume.size);
      transform.setPosition([
        offset[0] + (fire.x / fire.power) * unit + volume.along,
        offset[1] + fire.foot * unit + volume.up,
        offset[2] + (fire.z / fire.power) * unit,
      ]);
      view.getComponent<MaterialComponent>(MaterialComponent.componentName).material.shaderParams =
        volume.params;
    });
  }

  destroy(): void {
    for (const view of this.world.getEntitiesWithComponents([FlameViewComponent])) {
      this.world.removeEntity(view as Entity);
    }
  }

  // The burning props by the cell of the ground they burn in
  private fires(): Map<number, Fire> {
    const fires = new Map<number, Fire>();
    for (const entity of this.world.getEntitiesWithComponents([ReactivePropsComponent])) {
      const store = entity.getComponent<ReactivePropsComponent>(
        ReactivePropsComponent.componentName,
      ).carriers;
      if (!store) continue;
      const { rows, stride } = store;
      for (let at = 0; at < store.count * stride; at += stride) {
        const power = rows[at + PROP_ROW.power];
        if (!(power > 0)) continue;
        const x = rows[at + PROP_ROW.x];
        const y = rows[at + PROP_ROW.y];
        const z = rows[at + PROP_ROW.z];
        const key =
          (Math.floor(x / FIRE_CELL) + CELL_OFFSET) * 65536 +
          (Math.floor(z / FIRE_CELL) + CELL_OFFSET);
        let fire = fires.get(key);
        if (!fire) {
          fire = { key, power: 0, x: 0, z: 0, temperature: 0, foot: y, area: 0 };
          fires.set(key, fire);
        }
        fire.power += power;
        fire.x += x * power;
        fire.z += z * power;
        fire.temperature += rows[at + PROP_ROW.flameTemperature] * power;
        fire.foot = Math.min(fire.foot, y);
        fire.area += rows[at + PROP_ROW.flameBase];
      }
    }
    return merged(fires);
  }

  private createView(): Entity {
    const entity = this.world.createEntity('object') as Entity;
    entity.setLabel('flame');
    entity.addComponent(
      this.world.createComponent(Mesh3DComponent, { descriptor: { type: 'cube' } }),
    );
    entity.addComponent(this.world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
    entity.addComponent(this.world.createComponent(MeshRenderComponent, {}));
    entity.addComponent(
      this.world.createComponent(MaterialComponent, {
        material: {
          albedo: rgba('#000000'),
          metallic: 0,
          roughness: 0.5,
          emissive: rgba('#000000'),
          emissiveIntensity: 0,
          customShaderId: FLAME_VOLUME_SHADER_ID,
          shaderParams: {},
          materialType: 'normal' as const,
          alphaMode: 'blend' as const,
          blendMode: 'premultiplied' as const,
        },
      }),
    );
    entity.addComponent(this.world.createComponent(FlameViewComponent, undefined));
    this.world.addEntity(entity);
    return entity;
  }
}

// The fires of cells that touch along a side, as one fire each: keyed by its lowest cell
function merged(cells: Map<number, Fire>): Map<number, Fire> {
  const fires = new Map<number, Fire>();
  const seen = new Set<number>();
  for (const start of [...cells.keys()].sort((a, b) => a - b)) {
    if (seen.has(start)) continue;
    const fire: Fire = { ...cells.get(start)! };
    fires.set(start, fire);
    seen.add(start);
    const open = [start];
    for (let key = open.pop(); key !== undefined; key = open.pop()) {
      for (const beside of [key - 1, key + 1, key - 65536, key + 65536]) {
        const cell = cells.get(beside);
        if (!cell || seen.has(beside)) continue;
        seen.add(beside);
        open.push(beside);
        fire.power += cell.power;
        fire.x += cell.x;
        fire.z += cell.z;
        fire.temperature += cell.temperature;
        fire.foot = Math.min(fire.foot, cell.foot);
        fire.area += cell.area;
      }
    }
  }
  return fires;
}
