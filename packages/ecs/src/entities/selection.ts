import type { Vertex3D } from '@renderer/geometry/types';
import { Mesh3DComponent } from '../components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '../components/physics/Transform3DComponent';
import { MaterialComponent } from '../components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '../components/rendering/render/MeshRenderComponent';
import { SelectionMarkerComponent } from '../components/rendering/SelectionMarkerComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';
import { showDebugView } from '../systems/debug/bundle';
import { rgba } from '../utils/color';

const COLOR: [number, number, number, number] = [1, 0.8, 0.1, 1];

// The unit box about the origin, its twelve edges as a line list: SelectionMarkerSystem scales
// it to the target's bounds, and a line has no width for the scale to stretch
const CORNERS: Vertex3D[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
  position: [(i & 1) - 0.5, ((i >> 1) & 1) - 0.5, ((i >> 2) & 1) - 0.5],
  color: COLOR,
}));
// prettier-ignore
const EDGES = [
  0, 1, 2, 3, 4, 5, 6, 7, // along x
  0, 2, 1, 3, 4, 6, 5, 7, // along y
  0, 4, 1, 5, 2, 6, 3, 7, // along z
];

/** Whether `target`'s world bounds are outlined. */
export function boundsShown(world: World, target: Entity): boolean {
  return markerOf(world, target) !== undefined;
}

/**
 * Outlines `target`'s world bounds with a wire box (SelectionMarkerSystem, the debug view
 * `selectionMarkers`, shown with the first outline and gone with the last), or takes the outline away. Any number of entities may be outlined; removing one removes its outline.
 */
export function showBounds(world: World, target: Entity, shown: boolean): void {
  const marker = markerOf(world, target);
  if (marker && !shown) world.removeEntity(marker);
  if (marker || !shown) return;
  showDebugView(world, 'selectionMarkers');

  const entity = world.createEntity('ui');
  entity.setLabel('selection');
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'mesh', vertices: CORNERS, indices: EDGES, primitiveType: 'line-list' },
    }),
  );
  entity.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
  entity.addComponent(
    world.createComponent(MeshRenderComponent, { visible: false, castShadow: false }),
  );
  entity.addComponent(
    world.createComponent(MaterialComponent, {
      material: {
        albedo: rgba('#000000'),
        metallic: 0,
        roughness: 0.5,
        emissive: rgba('#000000'),
        emissiveIntensity: 0,
        customShaderId: 'coordinate_shader',
        materialType: 'normal' as const,
      },
    }),
  );
  entity.addComponent(world.createComponent(SelectionMarkerComponent, { target: target.id }));
  world.addEntity(entity);
}

function markerOf(world: World, target: Entity): Entity | undefined {
  return world
    .getEntitiesWithComponents([SelectionMarkerComponent])
    .find((marker) => marker.tryGetComponent(SelectionMarkerComponent)?.target === target.id);
}
