import {
  PropLauncherComponent,
  type PropLauncherProps,
} from '../components/physics/PropLauncherComponent';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { MaterialComponent } from '../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { ball } from '../systems/debug/StrikeViewSystem';
import type { Vec3 } from '../types/types';
import { rgba } from '../utils/color';

// The launcher's ball: its linear colour and opacity
const COLOR: [number, number, number] = [1.0, 0.5, 0.2];
const OPACITY = 0.6;

/**
 * A launcher of props (PropLauncherComponent) standing at `at` (world units), drawn as a ball of
 * `radius` world units where the props leave it.
 */
export function createPropLauncher(
  world: World,
  at: Vec3,
  radius: number,
  props: PropLauncherProps,
): Entity {
  const entity = world.createEntity('object');
  entity.setLabel('propLauncher');
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [...at],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  entity.addComponent(world.createComponent(PropLauncherComponent, props));
  const { vertices, indices } = ball(0);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, { descriptor: { type: 'mesh', vertices, indices } }),
  );
  entity.addComponent(
    world.createComponent(MeshRenderComponent, { visible: true, castShadow: false }),
  );
  entity.addComponent(
    world.createComponent(MaterialComponent, {
      material: {
        albedo: rgba('#ffffff'),
        metallic: 0,
        roughness: 1,
        emissive: rgba('#000000'),
        emissiveIntensity: 0,
        alphaMode: 'blend',
        materialType: 'normal',
        customShaderId: 'tint_shader',
        uniformBufferId: `propLauncher_${entity.id}`,
        shaderParams: { color: COLOR, opacity: OPACITY, inflate: radius },
      },
    }),
  );
  world.addEntity(entity);
  return entity;
}
