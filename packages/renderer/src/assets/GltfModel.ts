import { AlphaMode, BaseMaterial, FamilyMaterialDescriptor } from '../material/types';
import { mat4 } from 'gl-matrix';
import { GeometryData } from '../geometry/GeometryFactory';
import type { AnimatedModel } from '@animation/rig';

// A glTF document material converted for rendering: either the standard PBR family or an
// externally-joined family (HGRP presets keyed by material name).
export type GLTFPrimitiveMaterial = GLTFMaterial | FamilyMaterialDescriptor;

// Minimal CPU-side representation for GLTF
export interface GLTFPrimitive {
  geometry: GeometryData; // interleaved vertices [pos, normal, uv]
  material: GLTFPrimitiveMaterial;
}

export interface GLTFMesh {
  // The document mesh's name: the one handle a consumer has to tell a character's parts apart
  // (the export names weapon meshes `S_wpn_*`), since primitives carry no identity of their own.
  name: string;
  primitives: GLTFPrimitive[];
  // Morph targets (only on a mesh that has them): the default weights (glTF mesh.weights, 0
  // where absent) and the targets' names when the document records them.
  weights?: Float32Array;
  targetNames?: string[];
}
// A glTF primitive may legally reference no material (glTF 2.0 §3.7.2.1), in which case the
// spec's default material applies. It is resolved here, once, rather than at every draw:
// materialKey is what every GPU-resource cache is keyed by, so the absence has to become one
// shared identity — a per-entity stand-in would allocate an identical bind group per entity.
// The factors are the spec defaults; note metallic and roughness are 1, not the 0/0.5 a
// hand-written placeholder tends to carry.
export const GLTF_DEFAULT_MATERIAL: GLTFMaterial = {
  baseColorFactor: [1, 1, 1, 1],
  metallicFactor: 1,
  roughnessFactor: 1,
  emissiveFactor: [0, 0, 0],
  alphaMode: 'opaque',
  alphaCutoff: 0.5,
  doubleSided: false,
  normalScale: 1,
  occlusionStrength: 1,
  materialType: 'gltf',
  customShaderId: 'gltf_material_shader',
  materialKey: 'gltf_default_material',
};

// One scene node that references a mesh, flattened at load time with its world transform
// baked in. Several instances may share one meshIndex (glTF mesh reuse across nodes), so
// consumers must treat meshes as shared data and carry the transform per instance.
export interface GLTFMeshInstance {
  meshIndex: number;
  worldMatrix: mat4;
  // Index into GLTFModel.skins. A skinned instance is posed entirely by its joint palette:
  // worldMatrix is identity for it (glTF 2.0 §3.7.3.2 ignores the node transform).
  skinIndex?: number;
  // The node referencing the mesh, as an index into GLTFModel.nodes (the document's node
  // order). A rigid instance of a posed model follows this node's posed world matrix instead
  // of worldMatrix, which is its bind-pose value: a weapon parented to an animated hand joint.
  node: number;
}

/** Which UV set a map is laid out in and how it is tiled there: uv · scale + offset. */
export interface TextureUv {
  uvSet: 0 | 1;
  scale: [number, number];
  offset: [number, number];
}

export interface GLTFMaterial extends BaseMaterial {
  // PBR metallic roughness workflow
  baseColorFactor: [number, number, number, number];
  baseColorTexture?: string;
  // The first set as it is when absent
  baseColorUv?: TextureUv;
  // The same of the normal, metallic-roughness and occlusion maps
  surfaceUv?: TextureUv;

  metallicFactor: number;
  roughnessFactor: number;
  metallicRoughnessTexture?: string; // R=unused G=roughness B=metallic

  normalTexture?: string;
  normalScale?: number;

  occlusionTexture?: string;
  occlusionStrength?: number;

  emissiveTexture?: string;
  emissiveFactor: [number, number, number];

  alphaMode: AlphaMode;
  alphaCutoff: number;
  doubleSided: boolean;

  materialType: 'gltf';

  // Stable identity of the source document material (glTF materials are document-level and
  // shared across primitives); keys material GPU-resource caches downstream.
  materialKey: string;
}

// Every renderable drawing a glTF asset's primitive shares its GPU geometry under this id
export function gltfGeometryId(assetId: string, meshIndex: number, primitiveIndex: number): string {
  return `gltf_${assetId}_m${meshIndex}_p${primitiveIndex}`;
}

export const GLTF_TEXTURE_SLOTS = [
  'baseColorTexture',
  'metallicRoughnessTexture',
  'normalTexture',
  'occlusionTexture',
  'emissiveTexture',
] as const;

/** The registered texture ids the model's materials sample. */
export function gltfModelTextureIds(model: GLTFModel): Set<string> {
  const ids = new Set<string>();
  for (const mesh of model.meshes) {
    for (const { material } of mesh.primitives) {
      if (material.materialType === 'gltf') {
        for (const slot of GLTF_TEXTURE_SLOTS) {
          const id = material[slot];
          if (id) ids.add(id);
        }
      } else {
        for (const id of Object.values(material.textures)) ids.add(id);
      }
    }
  }
  return ids;
}

export interface GLTFModel extends AnimatedModel {
  meshes: GLTFMesh[];
  instances: GLTFMeshInstance[]; // flattened default-scene nodes that carry a mesh
  skins?: GLTFSkin[];
}

export interface GLTFSkin {
  joints: number[]; // joint node indices, in palette order
  inverseBindMatrices: Float32Array; // 16 floats per joint, palette order
}
