import { BackdropTag } from '@ecs/components/rendering/BackdropTag';
import { ColliderComponent } from '@ecs/components/physics/ColliderComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { MaterialComponent } from '@ecs/components/rendering/render/MaterialComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { Entity } from '@ecs/core/ecs/Entity';
import { World } from '@ecs/core/ecs/World';
import { rgba } from '@ecs/utils/color';
import type { Vertex3D } from '@renderer/geometry/types';
import type { ParamSchema } from '@renderer/params/schema';
import { CHECKERBOARD_PARAMS } from '@renderer/webGPU/core/shaders/types/material';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';

// The floor every stage stands on: an endless plane (y = -1 unless a stage moves it) with the
// checkerboard shader, whose colors, cell size and fade are its declared params, so an edit
// shows on the next frame. What is drawn is a patch of it under the camera (the shader carries
// it along), which fades into the clear color, so it has no visible edge against the backdrop;
// re-apply after changing either. Its collider is the endless plane itself. The world axes at
// the origin belong to the backdrop too, shown on request: they mark where the origin is.

export type FloorMode = 'checker' | 'solid' | 'hidden';

/**
 * The floor's settings a user edits, as controls: what the floor is, and the checkerboard
 * shader's own params (their ranges are the shader's declaration).
 */
export const FLOOR_PARAMS = {
  mode: {
    type: 'enum',
    options: ['checker', 'solid', 'hidden'] as FloorMode[],
    default: 'checker' as FloorMode,
    label: 'floor',
  },
  axes: { type: 'bool', default: false, label: 'originAxes' },
  colorA: { ...CHECKERBOARD_PARAMS.colorA, label: 'floorColorA' },
  colorB: { ...CHECKERBOARD_PARAMS.colorB, label: 'floorColorB' },
  cellSize: CHECKERBOARD_PARAMS.cellSize,
  fadeStart: CHECKERBOARD_PARAMS.fadeStart,
  fadeEnd: CHECKERBOARD_PARAMS.fadeEnd,
} as const satisfies ParamSchema;

/** The floor's fields worth showing in `mode`. */
export function floorFields(mode: FloorMode): (keyof typeof FLOOR_PARAMS)[] {
  if (mode === 'hidden') return ['mode', 'axes'];
  if (mode === 'solid') return ['mode', 'axes', 'colorA', 'fadeStart', 'fadeEnd'];
  return ['mode', 'axes', 'colorA', 'colorB', 'cellSize', 'fadeStart', 'fadeEnd'];
}

export const floorSettings = {
  mode: 'checker' as FloorMode,
  // Linear light, like the clear color
  colorA: [0.045, 0.045, 0.048] as [number, number, number],
  colorB: [0.032, 0.032, 0.035] as [number, number, number],
  // World units
  cellSize: 4,
  // World xz of a cell corner
  offset: [0, 0] as [number, number],
  // The plane's height and the side of the patch drawn under the camera, world units
  height: -1,
  // How far below that height the floor is drawn; what stands on it stays where it is
  drop: 0,
  size: 400,
  // Radial fade into the clear color, world units from the camera's target
  fadeStart: 12,
  fadeEnd: 40,
  // The world axes at the origin
  axes: false,
};

// The plane's mesh is built at its base size; `size` scales it
const FLOOR_MESH_SIZE = 400;

let floorTransform: Transform3DComponent | undefined;
let floorRender: MeshRenderComponent | undefined;
let floorMaterial: MaterialComponent | undefined;
let floorCollider: ColliderComponent | undefined;
let axesRender: MeshRenderComponent | undefined;

/** The floor and the world axes; floorSettings as they stand decide what shows. */
export function createBackdrop(world: World): void {
  createFloor(world);
  axesRender = createAxes(world).tryGetComponent(MeshRenderComponent);
  applyFloorSettings();
}

function createFloor(world: World): void {
  const plane = world.createEntity('object');
  plane.setLabel('plane');
  plane.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: {
        type: 'plane',
        params: { sx: FLOOR_MESH_SIZE, sy: FLOOR_MESH_SIZE, nx: 1, ny: 1, direction: 'y' },
      },
    }),
  );
  plane.addComponent(world.createComponent(Transform3DComponent, { position: [0, -1, 0] }));
  plane.addComponent(world.createComponent(MeshRenderComponent, {}));
  plane.addComponent(
    world.createComponent(MaterialComponent, {
      material: {
        albedo: rgba('#000000'),
        metallic: 0,
        roughness: 0.5,
        emissive: rgba('#000000'),
        emissiveIntensity: 0,
        customShaderId: 'checkerboard_shader',
        shaderParams: {},
        materialType: 'normal' as const,
      },
    }),
  );
  // What figures stand on wherever no scenery covers the floor
  plane.addComponent(world.createComponent(ColliderComponent, { shape3D: { kind: 'plane' } }));
  plane.addComponent(world.createComponent(BackdropTag, {}));
  floorTransform = plane.tryGetComponent(Transform3DComponent);
  floorCollider = plane.tryGetComponent(ColliderComponent);
  floorRender = plane.tryGetComponent(MeshRenderComponent);
  floorMaterial = plane.tryGetComponent(MaterialComponent);
  world.addEntity(plane);
}

function createAxes(world: World): Entity {
  const axes = world.createEntity('object');
  axes.setLabel('coordinate');
  // prettier-ignore
  const vertices: Vertex3D[] = [
    // x axis - red
    { position: [0.0, 0.0, 0.0], color: [1.0, 0.0, 0.0, 1.0] },
    { position: [1.0, 0.0, 0.0], color: [1.0, 0.0, 0.0, 1.0] },
    // y axis - green
    { position: [0.0, 0.0, 0.0], color: [0.0, 1.0, 0.0, 1.0] },
    { position: [0.0, 1.0, 0.0], color: [0.0, 1.0, 0.0, 1.0] },
    // z axis - blue
    { position: [0.0, 0.0, 0.0], color: [0.0, 0.0, 1.0, 1.0] },
    { position: [0.0, 0.0, 1.0], color: [0.0, 0.0, 1.0, 1.0] },
  ];
  axes.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: {
        type: 'mesh',
        vertices,
        indices: [0, 1, 2, 3, 4, 5],
        primitiveType: 'line-list',
      },
    }),
  );
  axes.addComponent(world.createComponent(Transform3DComponent, { position: [0, 0, 0] }));
  axes.addComponent(world.createComponent(MeshRenderComponent, {}));
  axes.addComponent(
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
  world.addEntity(axes);
  return axes;
}

/** Push floorSettings onto the floor; call after editing them. */
export function applyFloorSettings(): void {
  if (!floorTransform || !floorRender || !floorMaterial || !floorCollider) return;
  const { mode, colorA, colorB, cellSize, offset, height, drop, size, fadeStart, fadeEnd, axes } =
    floorSettings;
  if (axesRender) axesRender.visible = axes;
  floorTransform.setPosition([0, height - drop, 0]);
  floorTransform.setScale([size / FLOOR_MESH_SIZE, 1, size / FLOOR_MESH_SIZE]);
  floorRender.visible = mode !== 'hidden';
  floorCollider.enabled = mode !== 'hidden';
  floorMaterial.material.shaderParams = {
    cellSize,
    offset: [...offset],
    colorA: [...colorA],
    colorB: mode === 'solid' ? [...colorA] : [...colorB],
    fadeColor: [...sceneSettings.clearColor],
    fadeStart,
    fadeEnd,
  };
}
