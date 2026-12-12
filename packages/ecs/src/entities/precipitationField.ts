import { uniformFloat64 } from 'pure-rand/distribution/uniformFloat64';
import { uniformInt } from 'pure-rand/distribution/uniformInt';
import { mersenne } from 'pure-rand/generator/mersenne';
import type { GeometryData } from '@renderer/geometry/GeometryFactory';
import { MESH_INSTANCE, MESH_INSTANCE_FLOATS, type InstanceBatch } from '@renderer/frame/types';
import type { ProceduralMaterial } from '@renderer/material/procedural';
import {
  PrecipitationFieldComponent,
  type PrecipitationFieldSource,
} from '../components/environment/PrecipitationFieldComponent';
import { InstanceRenderComponent } from '../components/rendering/InstanceRenderComponent';
import type { Entity } from '../core/ecs/Entity';
import type { World } from '../core/ecs/World';

export interface PrecipitationFieldSpec {
  label: string;
  source: PrecipitationFieldSource;
  // World units per metre
  unit: number;
  // How many instances the field holds: what it shows at the weather's full intensity
  capacity: number;
  geometryId: string;
  geometryData: GeometryData;
  material: ProceduralMaterial;
  // Metres: the box's edge, and the range of an instance's size
  box: number;
  size: [number, number];
  // Metres per second, metres, radians per second (InstancePrecipitation)
  fall: number;
  sway: number;
  spin: number;
  // The ground the instances land on (world height), and the seconds they lie there; without
  // one they fall through the box forever
  ground?: { y: number; linger: number };
  seed: number;
}

/**
 * A precipitation field (PrecipitationFieldComponent): `capacity` instances of a procedural material, each at a
 * random place in the box, sized at random and given its own seed, uploaded once and moved by
 * the shader.
 */
export function createPrecipitationField(world: World, spec: PrecipitationFieldSpec): Entity {
  const generator = mersenne(spec.seed);
  const next = () => uniformFloat64(generator);
  const box = spec.box * spec.unit;
  const data = new Float32Array(spec.capacity * MESH_INSTANCE_FLOATS);
  for (let i = 0; i < spec.capacity; i++) {
    // A precipitation instance's record holds its size and place; the shader turns it
    const scale = spec.unit * (spec.size[0] + (spec.size[1] - spec.size[0]) * next());
    const offset = i * MESH_INSTANCE_FLOATS;
    data.set([scale, 0, 0, box * next()], offset + MESH_INSTANCE.row0);
    data.set([0, scale, 0, box * next()], offset + MESH_INSTANCE.row1);
    data.set([0, 0, scale, box * next()], offset + MESH_INSTANCE.row2);
    data.set([uniformInt(generator, 0, 0xffffff), 0, 0, 0], offset + MESH_INSTANCE.params);
  }

  const entity = world.createEntity('object');
  entity.setLabel(spec.label);
  const batch: InstanceBatch = {
    batchKey: `precipitationField:${entity.numericId}`,
    entityId: entity.numericId,
    geometryId: spec.geometryId,
    geometryData: spec.geometryData,
    materialKey: spec.material.materialKey,
    material: spec.material,
    precipitation: {
      box,
      fall: spec.fall * spec.unit,
      sway: spec.sway * spec.unit,
      spin: spec.spin,
      wind: [0, 0, 0],
      ground: spec.ground,
    },
    records: { kind: 'static', count: 0, data },
  };
  entity.addComponent(
    world.createComponent(PrecipitationFieldComponent, { source: spec.source, unit: spec.unit }),
  );
  entity.addComponent(world.createComponent(InstanceRenderComponent, { batches: [batch] }));
  world.addEntity(entity);
  return entity;
}
