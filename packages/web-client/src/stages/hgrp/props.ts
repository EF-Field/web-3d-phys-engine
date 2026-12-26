import { PlayerControlComponent } from '@ecs/components/movement/PlayerControlComponent';
import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import type { RigidPropKind } from '@ecs/components/physics/RigidPropsComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ActiveCameraTag } from '@ecs/components/rendering/camera/ActiveCameraTag';
import { Camera3DComponent } from '@ecs/components/rendering/camera/Camera3DComponent';
import type { World } from '@ecs/core/ecs/World';
import { PropEmitterComponent } from '@ecs/components/physics/PropEmitterComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import { createWorldEffect } from '@ecs/entities/areaEffects/worldEffect';
import { createRigidProps, dropProps, retireProps } from '@ecs/entities/rigidProps';
import { CollisionWorldSystem } from '@ecs/systems/physics/CollisionWorldSystem';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { Vec3 } from '@ecs/types/types';
import { GLTF_DEFAULT_MATERIAL, type GLTFMaterial } from '@renderer/assets/GltfModel';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { HGRP_FIRE_HEAT } from '@hgrp/physique/data';
import { ReactivePropsComponent } from '@reaction/ecs/ReactivePropsComponent';
import type { PropMatter } from '@reaction/world/props';
import { hgrpStage } from './characters';
import { hgrpLeafLook } from './proceduralLooks';

// Loose props to try the physics on: cubes added and removed by hand, heaps of leaves dropped by
// hand, and the leaf the leaf fall lets down

function look(key: string, color: [number, number, number], roughness: number): GLTFMaterial {
  return {
    ...GLTF_DEFAULT_MATERIAL,
    baseColorFactor: [color[0], color[1], color[2], 1],
    metallicFactor: 0,
    roughnessFactor: roughness,
    materialKey: `hgrp-loose-props:${key}`,
  };
}

/** A leaf as a loose prop: what air lifts, drawn procedurally under `materialKey`. */
export function hgrpLeafProp(materialKey: string): RigidPropKind {
  return {
    id: 'leaf',
    halfExtents: [0.04, 0.001, 0.025],
    mass: 0.001,
    air: 'plate',
    material: hgrpLeafLook(materialKey),
  };
}

/** What a leaf prop is made of: dry wood of its mass, with both its faces as its surface. */
export function hgrpLeafMatter(kind: RigidPropKind): PropMatter {
  const [x, , z] = kind.halfExtents;
  return {
    parts: [{ substance: 'wood', mass: kind.mass }],
    area: 2 * (2 * x) * (2 * z),
    gap: LEAF_GAP,
  };
}

// Metres of air between a lying leaf and what it lies on
const LEAF_GAP = 1e-3;

const CUBES = 'hgrp-cubes';
// How many cubes can be out at once
const CUBE_CAPACITY = 1000;
// Metres: a cube's edge at size 1, and the disc over the character added cubes drop from
export const CUBE_EDGE = 0.1;
const DROP_RADIUS = 3;
const DROP_HEIGHT = 3;

/**
 * The cubes' settings. They live on the cube field's entity (the emitter's sizes, the kind's
 * mass and colour) and apply to cubes added after a change; the colour shows on every cube.
 */
export const CUBE_PARAMS = {
  // Times the cube's edge, drawn per cube
  size: { type: 'range', default: [0.8, 1.6], min: 0.2, max: 5, step: 0.05 },
  // Kilograms a cubic metre
  density: { type: 'f32', default: 1, min: 0.1, max: 8000, step: 0.1 },
  color: { type: 'color', default: [0.45, 0.3, 0.15] },
} as const satisfies ParamSchema;

export type CubeSettings = ParamValues<typeof CUBE_PARAMS>;

/** The cube field, built on first use: what launchers throw. */
export function hgrpCubeField(world: World): Entity {
  return cubesOf(world) ?? buildCubes(world);
}

function cubesOf(world: World): Entity | undefined {
  return world
    .getEntitiesWithComponents([RigidPropsComponent, PropEmitterComponent])
    .find((entity) => entity.getLabel() === CUBES);
}

/** Kilograms of a cube at size 1, of `density` kilograms a cubic metre. */
export function massOf(density: number): number {
  return density * CUBE_EDGE ** 3;
}

// The cube field: every cube dormant until added. Its emitter lets none fall by itself (rate 0):
// it holds where and how big added cubes drop, and their random stream
function buildCubes(world: World): Entity {
  const unit = hgrpStage.globalScale;
  const { size, density, color } = CUBE_PARAMS;
  const half = CUBE_EDGE / 2;
  return createRigidProps(
    world,
    {
      label: CUBES,
      unit,
      kinds: [
        {
          id: 'cube',
          halfExtents: [half, half, half],
          mass: massOf(density.default),
          air: 'body',
          material: look('cube', [...color.default], 0.6),
        },
      ],
      props: Array.from({ length: CUBE_CAPACITY }, () => ({
        kind: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        dormant: true,
      })),
    },
    [
      world.createComponent(PropEmitterComponent, {
        source: 'leaves',
        rate: 0,
        size: [...size.default],
        radius: DROP_RADIUS * unit,
        height: DROP_HEIGHT * unit,
        seed: 5,
      }),
    ],
  );
}

/** The cubes' settings and how many are out. */
export function hgrpCubes(world: World): CubeSettings & { count: number; capacity: number } {
  const entity = cubesOf(world);
  if (!entity) {
    const { size, density, color } = CUBE_PARAMS;
    return {
      size: [...size.default],
      density: density.default,
      color: [...color.default],
      count: 0,
      capacity: CUBE_CAPACITY,
    };
  }
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const kind = field.kinds[0];
  const [r, g, b] = (kind.material as GLTFMaterial).baseColorFactor;
  return {
    size: [emitter.size[0], emitter.size[1]],
    density: kind.mass / CUBE_EDGE ** 3,
    color: [r, g, b],
    count: field.liveCounts()[0],
    capacity: field.props.length,
  };
}

export function setHGRPCube<K extends keyof CubeSettings>(
  world: World,
  name: K,
  value: CubeSettings[K],
): void {
  const entity = cubesOf(world) ?? buildCubes(world);
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const kind = field.kinds[0];
  switch (name) {
    case 'size':
      entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName).size = [
        ...(value as [number, number]),
      ];
      break;
    case 'density':
      kind.mass = massOf(value as number);
      break;
    case 'color': {
      // A material's uniforms are written when its key is first seen: a new colour, a new key
      const [r, g, b] = value as CubeSettings['color'];
      kind.material = look(`cube:${r},${g},${b}`, [r, g, b], 0.6);
      const batch = entity.getComponent<InstanceRenderComponent>(
        InstanceRenderComponent.componentName,
      ).batches[0];
      batch.material = kind.material;
      batch.materialKey = kind.material.materialKey;
      break;
    }
  }
}

/**
 * Drops `count` cubes from the air over the controlled character (the camera's target when none
 * is controlled); returns how many dropped: fewer once every cube is out.
 */
export function addHGRPCubes(world: World, count: number): number {
  const props = propWorldOf(world);
  if (!props) return 0;
  const entity = cubesOf(world) ?? buildCubes(world);
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  const unit = hgrpStage.globalScale;
  return dropProps(
    props,
    entity,
    count,
    {
      kind: 0,
      focus: hgrpGroundUnder(world, hgrpFocus(world), unit),
      radius: emitter.radius,
      height: emitter.height,
      size: emitter.size,
    },
    emitter.generator,
  );
}

/** Takes `count` cubes, picked at random, away (every cube without a count). */
export function removeHGRPCubes(world: World, count = Infinity): number {
  const props = propWorldOf(world);
  const entity = cubesOf(world);
  if (!props || !entity) return 0;
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  return retireProps(props, entity, count, emitter.generator);
}

const LEAF_PILES = 'hgrp-leaf-piles';
// How many leaves the dropped heaps can hold at once
const LEAF_PILE_CAPACITY = 4000;
// Metres: the disc a heap's leaves are let down over, and from how high
const LEAF_PILE_RADIUS = 0.6;
const LEAF_PILE_HEIGHT = 0.4;
// Times a leaf's size, drawn per leaf, and the height a leaf adds to its heap, in its thickness
const LEAF_PILE_SIZE: [number, number] = [0.7, 1.4];
const LEAF_PILE_BULK = 3;

function leafPilesOf(world: World): Entity | undefined {
  return world
    .getEntitiesWithComponents([RigidPropsComponent, PropEmitterComponent])
    .find((entity) => entity.getLabel() === LEAF_PILES);
}

// The leaves of the heaps dropped by hand: every leaf dormant until dropped, lying in heaps once
// at rest. Its emitter lets none fall by itself (rate 0): it holds the drop and its random stream
function buildLeafPiles(world: World): Entity {
  const unit = hgrpStage.globalScale;
  const kind = hgrpLeafProp('hgrp-leaf-piles:leaf');
  const entity = createRigidProps(
    world,
    {
      label: LEAF_PILES,
      unit,
      kinds: [kind],
      props: Array.from({ length: LEAF_PILE_CAPACITY }, (_, i) => ({
        kind: 0,
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
        seed: (i * 2654435761) >>> 8,
        dormant: true,
      })),
    },
    [
      world.createComponent(PropEmitterComponent, {
        source: 'leaves',
        rate: 0,
        size: [...LEAF_PILE_SIZE],
        radius: LEAF_PILE_RADIUS * unit,
        height: LEAF_PILE_HEIGHT * unit,
        seed: 17,
      }),
      new ReactivePropsComponent({ matter: [hgrpLeafMatter(kind)] }),
    ],
  );
  // A cell about a leaf of the middle size long
  const length = 2 * kind.halfExtents[0] * unit * ((LEAF_PILE_SIZE[0] + LEAF_PILE_SIZE[1]) / 2);
  entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName).modules = {
    heap: { cellSize: length, bulk: LEAF_PILE_BULK },
    clusters: true,
    crowd: true,
  };
  return entity;
}

/** How many leaves of the dropped heaps are out, of how many they can hold. */
export function hgrpLeafPiles(world: World): { count: number; capacity: number } {
  const field = leafPilesOf(world)?.getComponent<RigidPropsComponent>(
    RigidPropsComponent.componentName,
  );
  return {
    count: field ? field.liveCounts()[0] : 0,
    capacity: field ? field.props.length : LEAF_PILE_CAPACITY,
  };
}

/**
 * Lets a heap of `count` leaves down onto the ground at the controlled character (the camera's
 * target when none is controlled); returns how many dropped: fewer once every leaf is out.
 */
export function addHGRPLeafPile(world: World, count: number): number {
  const props = propWorldOf(world);
  if (!props) return 0;
  const entity = leafPilesOf(world) ?? buildLeafPiles(world);
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  const unit = hgrpStage.globalScale;
  return dropProps(
    props,
    entity,
    count,
    {
      kind: 0,
      focus: hgrpGroundUnder(world, hgrpFocus(world), unit),
      radius: emitter.radius,
      height: emitter.height,
      size: emitter.size,
    },
    emitter.generator,
  );
}

/** Takes every leaf of the dropped heaps away. */
export function removeHGRPLeafPiles(world: World): number {
  const props = propWorldOf(world);
  const entity = leafPilesOf(world);
  if (!props || !entity) return 0;
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  return retireProps(props, entity, Infinity, emitter.generator);
}

/** What the next fire is lit with. */
export const FIRE_PARAMS = {
  // Metres: the disc of ground it heats. Leaves that fell about lie far apart, a few to the
  // square metre; a torch's 0.15 lights a heap at one place, to burn on from there by itself
  fireRadius: { type: 'f32', default: 1, min: 0.1, max: 4, step: 0.05 },
  // Metres over the ground it heats up to: past a ball of leaves an attractor holds in the air
  fireHeight: { type: 'f32', default: 2.5, min: 0.1, max: 6, step: 0.1 },
} as const satisfies ParamSchema;

export type FireSettings = ParamValues<typeof FIRE_PARAMS>;

/**
 * Lays the heat of a skill's fire hit (HGRP_FIRE_HEAT) on the ground at the controlled character
 * (the camera's target when none is controlled): what burns there is lit, where the stage's
 * physics is simulated (matter does not react at the simple level).
 */
export function lightHGRPFire(world: World, fire: FireSettings): void {
  const unit = hgrpStage.globalScale;
  const ground = hgrpGroundUnder(world, hgrpFocus(world), unit);
  createWorldEffect(
    world,
    {
      kind: 'heat',
      region: {
        kind: 'cylinder',
        base: [0, 0, 0],
        radius: fire.fireRadius,
        height: fire.fireHeight,
      },
      ...HGRP_FIRE_HEAT.skill,
    },
    { at: [ground[0], ground[1], ground[2]], unit },
  );
}

function propWorldOf(world: World): PropWorldSystem | null {
  return world.getSystem<PropWorldSystem>(PropWorldSystem.systemName, SystemPriorities.RENDER);
}

function collisionOf(world: World): CollisionWorldSystem | null {
  return world.getSystem<CollisionWorldSystem>(
    CollisionWorldSystem.systemName,
    SystemPriorities.RENDER,
  );
}

/** Where things are laid by hand: under the controlled character, or the camera's target without one. */
export function hgrpFocus(world: World): Vec3 {
  const controlled = world.getEntitiesWithComponents([PlayerControlComponent])[0];
  const position = controlled?.tryGetComponent(Transform3DComponent)?.position;
  if (position) return [position[0], position[1], position[2]];
  const camera = world.getEntitiesWithComponents([ActiveCameraTag])[0];
  const target = camera?.tryGetComponent(Camera3DComponent)?.target;
  return target ? [target[0], target[1], target[2]] : [0, hgrpStage.groundY, 0];
}

/**
 * The ground `ahead` metres out along the view from what the middle of the screen looks at (the
 * followed character, in control mode), so what is laid there stands in view beside that point
 * rather than on it; none without a camera.
 */
export function hgrpGroundAhead(world: World, ahead: number, unit: number): Vec3 | undefined {
  const camera = world.getEntitiesWithComponents([ActiveCameraTag])[0];
  const target = camera?.tryGetComponent(Camera3DComponent)?.target;
  const eye = camera?.tryGetComponent(Transform3DComponent)?.position;
  if (!target || !eye) return undefined;
  const dx = target[0] - eye[0];
  const dz = target[2] - eye[2];
  const across = Math.hypot(dx, dz);
  const out = across > 0 ? (ahead * unit) / across : 0;
  return hgrpGroundUnder(world, [target[0] + dx * out, target[1], target[2] + dz * out], unit);
}

/** The ground below `point` (the floor's height where the collision world has none). */
export function hgrpGroundUnder(world: World, point: Vec3, unit: number): Vec3 {
  const hit = collisionOf(world)?.castGround(
    [point[0], point[1] + 2 * unit, point[2]],
    [0, -1, 0],
    10 * unit,
  );
  return [point[0], hit ? hit.point[1] : hgrpStage.groundY, point[2]];
}
