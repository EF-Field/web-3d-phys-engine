import { PropEmitterComponent } from '@ecs/components/physics/PropEmitterComponent';
import { RigidPropsComponent } from '@ecs/components/physics/RigidPropsComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createRigidProps } from '@ecs/entities/rigidProps';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import { PropWorldSystem } from '@ecs/systems/physics/props/main/PropWorldSystem';
import type { ProceduralMaterial, ProceduralParams } from '@renderer/material/procedural';
import type { ParamSchema, ParamValues } from '@renderer/params/schema';
import { ReactivePropsComponent } from '@reaction/ecs/ReactivePropsComponent';
import { hgrpStage } from './characters';
import {
  LEAF_PALETTE_NAMES,
  LEAF_PALETTES,
  type LeafPalette,
  leafPaletteColors,
} from './proceduralLooks';
import { hgrpLeafMatter, hgrpLeafProp } from './props';

// Leaves that fall about the character while the weather's leavesFalling asks for them, and
// stay where they land: loose props the wind, walking and skills move like the others

const LABEL = 'hgrp-leaf-fall';
// Metres: how high above the character they are let go
const HEIGHT = 5;

/**
 * The leaf fall's settings. They live on its entity (the emitter's rate and sizes, the field's
 * capacity, the look's palette), so this block is read from and written to the world.
 */
export const LEAF_FALL_PARAMS = {
  // Leaves a second
  rate: { type: 'f32', default: 12, min: 0, max: 300, step: 1, commit: 'release' },
  // How many can lie about before the oldest falls again; changing it clears the ground
  capacity: { type: 'i32', default: 3000, min: 100, max: 20000, step: 100, commit: 'release' },
  // Leaves at rest lie in heaps out of the physics, lifted again by wind and strikes
  pile: { type: 'bool', default: true },
  // The height a leaf adds to its heap, in its thickness (loose leaves heap up higher)
  bulk: { type: 'f32', default: 3, min: 1, max: 12, step: 0.5 },
  // Tint each leaf by where it is: in a heap, moving, or asleep out of one
  showPile: { type: 'bool', default: false },
  // Metres: the disc about the character they fall over (a narrow one heaps them up); by default
  // it covers the air's window (12 m across) to its corners
  radius: { type: 'f32', default: 9, min: 0.5, max: 20, step: 0.5 },
  // Times a leaf's size, drawn per leaf
  size: { type: 'range', default: [0.7, 1.4], min: 0.2, max: 3, step: 0.05 },
  palette: { type: 'enum', options: LEAF_PALETTE_NAMES, default: 'mixed' as LeafPalette },
} as const satisfies ParamSchema;

export type LeafFallSettings = ParamValues<typeof LEAF_FALL_PARAMS>;

function leafFallOf(world: World): Entity | undefined {
  return world
    .getEntitiesWithComponents([RigidPropsComponent, PropEmitterComponent])
    .find((entity) => entity.getLabel() === LABEL);
}

function leafMaterialOf(entity: Entity): Extract<ProceduralMaterial, { shape: 'leaf' }> {
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  return field.kinds[0].material as Extract<ProceduralMaterial, { shape: 'leaf' }>;
}

function samePalette(a: readonly (readonly number[])[], b: readonly (readonly number[])[]) {
  return a.length === b.length && a.every((color, i) => color.every((v, k) => v === b[i][k]));
}

function build(
  world: World,
  capacity: number,
  rate: number,
  radius: number,
  size: [number, number],
  pile: boolean,
  look: Partial<ProceduralParams<'leaf'>>,
): void {
  const unit = hgrpStage.globalScale;
  const kind = hgrpLeafProp('hgrp-leaf-fall:leaf');
  (kind.material as Extract<ProceduralMaterial, { shape: 'leaf' }>).params = look;
  const entity = createRigidProps(
    world,
    {
      label: LABEL,
      unit,
      kinds: [kind],
      props: Array.from({ length: capacity }, (_, i) => ({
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
        rate,
        size,
        radius: radius * unit,
        height: HEIGHT * unit,
        seed: 11,
      }),
      new ReactivePropsComponent({ matter: [hgrpLeafMatter(kind)] }),
    ],
  );
  if (pile) {
    // A cell about a leaf of the middle size long
    const length = 2 * kind.halfExtents[0] * unit * ((size[0] + size[1]) / 2);
    entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName).modules = {
      heap: { cellSize: length, bulk: LEAF_FALL_PARAMS.bulk.default },
      clusters: true,
      crowd: true,
    };
  }
}

export function installHGRPLeafFall(world: World): void {
  const { capacity, rate, size, pile, palette } = LEAF_FALL_PARAMS;
  const { radius } = LEAF_FALL_PARAMS;
  build(world, capacity.default, rate.default, radius.default, [...size.default], pile.default, {
    palette: leafPaletteColors(palette.default),
  });
}

export function hgrpLeafFall(world: World): LeafFallSettings | undefined {
  const entity = leafFallOf(world);
  if (!entity) return undefined;
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
  const colors = leafMaterialOf(entity).params.palette ?? [];
  const palette =
    LEAF_PALETTE_NAMES.find((name) => samePalette(LEAF_PALETTES[name], colors)) ??
    LEAF_FALL_PARAMS.palette.default;
  return {
    rate: emitter.rate,
    capacity: field.props.length,
    radius: emitter.radius / hgrpStage.globalScale,
    pile: field.modules !== undefined,
    bulk: field.modules?.heap?.bulk ?? LEAF_FALL_PARAMS.bulk.default,
    showPile: field.highlight,
    size: [emitter.size[0], emitter.size[1]],
    palette,
  };
}

export function setHGRPLeafFall<K extends keyof LeafFallSettings>(
  world: World,
  name: K,
  value: LeafFallSettings[K],
): void {
  const entity = leafFallOf(world);
  if (!entity) return;
  const emitter = entity.getComponent<PropEmitterComponent>(PropEmitterComponent.componentName);
  const material = leafMaterialOf(entity);
  switch (name) {
    case 'rate':
      emitter.rate = value as number;
      break;
    case 'radius':
      emitter.radius = (value as number) * hgrpStage.globalScale;
      break;
    case 'size':
      emitter.size = [...(value as [number, number])];
      break;
    case 'bulk': {
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      if (field.modules?.heap) field.modules.heap.bulk = value as number;
      break;
    }
    case 'showPile': {
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      field.highlight = value as boolean;
      break;
    }
    case 'palette':
      material.params.palette = leafPaletteColors(value as LeafPalette);
      break;
    case 'capacity':
    case 'pile': {
      const field = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName);
      const capacity = name === 'capacity' ? (value as number) : field.props.length;
      const pile = name === 'pile' ? (value as boolean) : field.modules !== undefined;
      world.removeEntity(entity);
      build(
        world,
        capacity,
        emitter.rate,
        emitter.radius / hgrpStage.globalScale,
        [...emitter.size],
        pile,
        { ...material.params },
      );
      break;
    }
  }
}

/**
 * Where the leaves are: lying in heaps, flying out of them without bodies, moving and asleep as
 * bodies; the world's step time.
 */
export interface LeafFallStats {
  piled: number;
  flying: number;
  clustered: number;
  clusters: number;
  moving: number;
  sleeping: number;
  physicsMs: number;
}

export function hgrpLeafFallStats(world: World): LeafFallStats | undefined {
  const entity = leafFallOf(world);
  if (!entity) return undefined;
  const stats = entity.getComponent<RigidPropsComponent>(RigidPropsComponent.componentName).stats;
  const props = world.getSystem<PropWorldSystem>(
    PropWorldSystem.systemName,
    SystemPriorities.RENDER,
  );
  return {
    piled: stats?.piled ?? 0,
    flying: stats?.flying ?? 0,
    clustered: stats?.clustered ?? 0,
    clusters: stats?.clusters ?? 0,
    moving: stats?.moving ?? 0,
    sleeping: stats?.sleeping ?? 0,
    physicsMs: props?.callMs ?? 0,
  };
}

/** The leaves' look (the leaf shape's parameters other than its palette), edited in place. */
export function hgrpLeafLookParams(world: World): Partial<ProceduralParams<'leaf'>> | undefined {
  const entity = leafFallOf(world);
  return entity && leafMaterialOf(entity).params;
}
