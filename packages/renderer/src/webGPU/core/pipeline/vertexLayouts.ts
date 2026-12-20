import {
  MESH_INSTANCE,
  MESH_INSTANCE_FLOATS,
  PARTICLE_INSTANCE,
  PARTICLE_INSTANCE_FLOATS,
} from '../../../frame/types';
import { VertexFormat } from '../../../geometry/GeometryFactory';

/**
 * The fixed glTF vertex buffer layout: GLTF_VERTEX_FLOATS per vertex, matching the packing order in
 * AssetLoader.convertGLTFPrimitiveToGeometry. Single definition shared by PipelineManager
 * (material pipelines) and pass-private pipelines (HGRP outline).
 */
export function createGltfVertexBufferLayout(): GPUVertexBufferLayout {
  const attributes: GPUVertexAttribute[] = [];
  let offset = 0;

  // Position (location 0) - 3 floats
  attributes.push({ format: 'float32x3', offset, shaderLocation: 0 });
  offset += 12;

  // Normal (location 1) - 3 floats
  attributes.push({ format: 'float32x3', offset, shaderLocation: 1 });
  offset += 12;

  // Texcoord_0 (location 2) - 2 floats
  attributes.push({ format: 'float32x2', offset, shaderLocation: 2 });
  offset += 8;

  // Texcoord_1 (location 3) - 2 floats
  attributes.push({ format: 'float32x2', offset, shaderLocation: 3 });
  offset += 8;

  // Color_0 (location 4) - 4 floats
  attributes.push({ format: 'float32x4', offset, shaderLocation: 4 });
  offset += 16;

  // Joints_0 (location 5) - 4 uints
  attributes.push({ format: 'uint32x4', offset, shaderLocation: 5 });
  offset += 16;

  // Weights_0 (location 6) - 4 floats
  attributes.push({ format: 'float32x4', offset, shaderLocation: 6 });
  offset += 16;

  // Tangent (location 7) - 4 floats
  attributes.push({ format: 'float32x4', offset, shaderLocation: 7 });
  offset += 16;

  // Texcoord_2 and Texcoord_3 (locations 12, 13) - 2 floats each; 8 to 11 are an instanced draw's
  // rows (MESH_INSTANCE_LOCATIONS)
  attributes.push({ format: 'float32x2', offset, shaderLocation: 12 });
  offset += 8;
  attributes.push({ format: 'float32x2', offset, shaderLocation: 13 });
  offset += 8;

  return {
    arrayStride: offset, // GLTF_VERTEX_FLOATS * 4
    attributes,
  };
}

// Shader locations of the per-instance attributes, in core/particle_instance.wgsl
// ParticleVertexInput order. Offsets and formats are derived from PARTICLE_INSTANCE, so the
// buffer layout cannot drift from the record the simulation writes.
const PARTICLE_INSTANCE_ATTRIBUTES: ReadonlyArray<{
  field: keyof typeof PARTICLE_INSTANCE;
  location: number;
  components: 1 | 3 | 4;
}> = [
  { field: 'position', location: 3, components: 3 },
  { field: 'size', location: 4, components: 3 },
  { field: 'rotation', location: 5, components: 3 },
  { field: 'agePercent', location: 6, components: 1 },
  { field: 'color', location: 7, components: 4 },
  { field: 'velocity', location: 8, components: 3 },
  { field: 'frame', location: 9, components: 1 },
  { field: 'custom1', location: 10, components: 4 },
  { field: 'custom2', location: 11, components: 4 },
  { field: 'random', location: 12, components: 1 },
];

const FLOAT_FORMATS: Record<1 | 3 | 4, GPUVertexFormat> = {
  1: 'float32',
  3: 'float32x3',
  4: 'float32x4',
};

/** Buffer 1 of a particle draw: one ParticleBatch instance record per instance. */
export function createParticleInstanceBufferLayout(): GPUVertexBufferLayout {
  return {
    arrayStride: PARTICLE_INSTANCE_FLOATS * 4,
    stepMode: 'instance',
    attributes: PARTICLE_INSTANCE_ATTRIBUTES.map(({ field, location, components }) => ({
      format: FLOAT_FORMATS[components],
      offset: PARTICLE_INSTANCE[field] * 4,
      shaderLocation: location,
    })),
  };
}

/**
 * Buffer 0 of a particle draw: the shape's position / normal / uv at locations 0-2, read out
 * of the geometry's own vertex format. Only those three: locations 3 and up belong to the
 * instance buffer, so a glTF mesh's remaining attributes must stay out of the layout.
 */
export function createParticleShapeBufferLayout(vertexFormat: VertexFormat): GPUVertexBufferLayout {
  switch (vertexFormat) {
    case 'full':
      // GeometryFactory's interleaved position(3) + normal(3) + uv(2)
      return {
        arrayStride: 32,
        attributes: [
          { format: 'float32x3', offset: 0, shaderLocation: 0 },
          { format: 'float32x3', offset: 12, shaderLocation: 1 },
          { format: 'float32x2', offset: 24, shaderLocation: 2 },
        ],
      };
    case 'gltf': {
      const gltf = createGltfVertexBufferLayout();
      return {
        arrayStride: gltf.arrayStride,
        attributes: Array.from(gltf.attributes).filter((a) => a.shaderLocation <= 2),
      };
    }
    default:
      throw new Error(
        `A particle shape needs a 'full' or 'gltf' vertex format, got '${vertexFormat}'`,
      );
  }
}

// Shader locations of the per-instance rows of an instance batch (materials/GltfInstanced.wgsl
// InstanceInput), after the glTF vertex's eight
const MESH_INSTANCE_LOCATIONS: Record<keyof typeof MESH_INSTANCE, number> = {
  row0: 8,
  row1: 9,
  row2: 10,
  params: 11,
};

/** Buffer 1 of an instanced mesh draw: one MESH_INSTANCE record per instance. */
export function createMeshInstanceBufferLayout(): GPUVertexBufferLayout {
  return {
    arrayStride: MESH_INSTANCE_FLOATS * 4,
    stepMode: 'instance',
    attributes: (Object.keys(MESH_INSTANCE) as (keyof typeof MESH_INSTANCE)[]).map((field) => ({
      format: 'float32x4',
      offset: MESH_INSTANCE[field] * 4,
      shaderLocation: MESH_INSTANCE_LOCATIONS[field],
    })),
  };
}
