import { AirFlowComponent, type AirFlowField } from '@ecs/components/physics/AirFlowComponent';
import { ColliderComponent } from '@ecs/components/physics/ColliderComponent';
import {
  type RigidProp,
  type RigidPropKind,
  RigidPropsComponent,
} from '@ecs/components/physics/RigidPropsComponent';
import { InstanceRenderComponent } from '@ecs/components/rendering/InstanceRenderComponent';
import { SystemPriorities } from '@ecs/constants/systemPriorities';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { createRigidProps, scatterProps } from '@ecs/entities/rigidProps';
import { PropWorldSystem } from '@ecs/systems/physics/props/PropWorldSystem';
import type { Air } from '@reaction/air/air';
import type { Vec3 } from '@reaction/core/geometry';
import { hgrpLeafLook } from './hgrp/proceduralLooks';

/**
 * The reaction air as the loose props read it (AirFlowComponent): the grid laid in the world at
 * `offset` plus its origin, `unit` world units a metre. Its arrays are the air's own.
 */
export function airFlowOf(air: Air, unit: number, offset: Vec3): AirFlowField {
  return {
    unit,
    origin: [
      offset[0] + air.origin[0] * unit,
      offset[1] + air.origin[1] * unit,
      offset[2] + air.origin[2] * unit,
    ],
    cellSize: air.cellSize,
    nx: air.nx,
    ny: air.ny,
    nz: air.nz,
    u: air.u,
    v: air.v,
    w: air.w,
    density: air.density,
    wind: air.wind,
    ambientDensity: air.reservoir.mass / air.reservoir.volume,
  };
}

// Small dry leaves, 2.4 × 1.6 cm, 30 mg
const LEAF: RigidPropKind = {
  id: 'reaction-bench:loose-leaf',
  halfExtents: [0.012, 0.0003, 0.008],
  mass: 3e-5,
  air: 'plate',
  material: hgrpLeafLook('reaction-bench:loose-leaf', 'autumn'),
};
const LYING = 16;
// Leaves let go over the specimen a second; the oldest is let go again once all are out
const FALLING = 40;
const FALLING_RATE = 2;
// m: the disc the lying leaves are scattered over, the one they fall from and its height
const LYING_RADIUS = 0.06;
const FALLING_RADIUS = 0.015;
const FALLING_HEIGHT = 0.15;

/** Where the bench's floor slab lies, metres: its footprint and thickness. */
export interface BenchSlab {
  origin: readonly [number, number, number];
  size: readonly [number, number];
  thickness: number;
}

/**
 * Loose leaves on the bench, moved by its air: some lying around the specimen, more let go over
 * it all along, on a slab the floor's footprint. They take the air's flow once the air has a place.
 */
export class BenchLeaves {
  private lying: Entity | undefined;
  private falling: { entity: Entity; from: RigidProp[]; next: number; owed: number } | undefined;
  private slab: ColliderComponent | undefined;
  private readonly flow = new AirFlowComponent();

  constructor(
    private readonly world: World,
    scene: Entity,
  ) {
    scene.addComponent(this.flow);
  }

  /** Scatters the leaves anew at the bench's scale, `floor` the world height of its top. */
  reset(unit: number, floor: number, slab: BenchSlab): void {
    if (this.lying) this.world.removeEntity(this.lying);
    if (this.falling) this.world.removeEntity(this.falling.entity);
    const [w, d] = slab.size;
    const shape3D: ColliderComponent['shape3D'] = {
      kind: 'box',
      center: [
        (slab.origin[0] + w / 2) * unit,
        floor - (slab.thickness / 2) * unit,
        (slab.origin[2] + d / 2) * unit,
      ],
      halfExtents: [(w / 2) * unit, (slab.thickness / 2) * unit, (d / 2) * unit],
    };
    if (this.slab) {
      this.slab.shape3D = shape3D;
    } else {
      const entity = this.world.createEntity('object');
      entity.setLabel('bench slab');
      this.slab = this.world.createComponent(ColliderComponent, { shape3D }) as ColliderComponent;
      entity.addComponent(this.slab);
      this.world.addEntity(entity);
    }
    this.lying = createRigidProps(this.world, {
      label: 'bench leaves',
      unit,
      kinds: [LEAF],
      props: scatterProps({
        counts: [LYING],
        center: [0, floor, 0],
        radius: LYING_RADIUS * unit,
        height: 0.01 * unit,
        seed: 7,
      }),
    });
    const from = scatterProps({
      counts: [FALLING],
      center: [0, floor + FALLING_HEIGHT * unit, 0],
      radius: FALLING_RADIUS * unit,
      height: 0.04 * unit,
      seed: 8,
    });
    const entity = createRigidProps(this.world, {
      label: 'bench falling leaves',
      unit,
      kinds: [LEAF],
      props: from.map((prop) => ({ ...prop, dormant: true })),
    });
    this.falling = { entity, from, next: 0, owed: 0 };
  }

  /**
   * Hands the props the air's flow as it is now (none while the air has no place) and lets the
   * leaves due fall.
   */
  update(air: Air | undefined, unit: number, offset: Vec3): void {
    this.flow.field = air && airFlowOf(air, unit, offset);
    const props = this.world.getSystem<PropWorldSystem>(
      PropWorldSystem.systemName,
      SystemPriorities.RENDER,
    );
    const falling = this.falling;
    if (!props || !falling) return;
    const field = falling.entity.getComponent<RigidPropsComponent>(
      RigidPropsComponent.componentName,
    );
    falling.owed += FALLING_RATE * props.stepped;
    for (; falling.owed >= 1; falling.owed--) {
      const { position, rotation } = falling.from[falling.next];
      props.placeProp(field, falling.next, position, rotation);
      falling.next = (falling.next + 1) % FALLING;
    }
    const { records } = falling.entity.getComponent<InstanceRenderComponent>(
      InstanceRenderComponent.componentName,
    ).batches[0];
    if (records.kind === 'upload') records.count = field.liveCounts()[0];
  }
}
