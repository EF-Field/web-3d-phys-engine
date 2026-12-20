// A glTF document read into the engine's plain CPU data: interleaved geometry, the scene's mesh
// instances, the rig and clips, and each document material as its factors and embedded image
// bytes. Pure data out — typed arrays the caller owns — so the whole read can run on an asset
// worker and cross to the main thread by transfer; turning a material into a renderable one
// (a family's resolver, texture registration) stays with the loader.

import type { Document, Material, Mesh, Node, Primitive } from '@gltf-transform/core';
import { mat4 } from 'gl-matrix';
import type { GeometryData, GeometryMorphTargets, VertexFormat } from '../geometry/GeometryFactory';
import type { AlphaMode } from '../material/types';
import { readAccessorFloats } from './accessor';
import { extractGLTFRig } from './gltfAnimations';
import {
  GLTF_TEXTURE_SLOTS,
  type GLTFMaterial,
  type GLTFMesh,
  type GLTFMeshInstance,
  type GLTFModel,
} from './GltfModel';
import { GLTF_VERTEX_ATTRIBUTES, GLTF_VERTEX_FLOATS } from '../geometry/gltfVertex';

export type GLTFTextureSlot = (typeof GLTF_TEXTURE_SLOTS)[number];

export interface GLTFEmbeddedImage {
  bytes: Uint8Array;
  mimeType: string;
}

/** A document material as authored: what a material family's resolver builds from. */
export interface ParsedGLTFMaterial {
  name: string;
  factors: Pick<
    GLTFMaterial,
    | 'baseColorFactor'
    | 'metallicFactor'
    | 'roughnessFactor'
    | 'emissiveFactor'
    | 'alphaMode'
    | 'alphaCutoff'
    | 'doubleSided'
    | 'normalScale'
    | 'occlusionStrength'
  >;
  images: Partial<Record<GLTFTextureSlot, GLTFEmbeddedImage>>;
}

export interface ParsedGLTFMesh extends Omit<GLTFMesh, 'primitives'> {
  // material: index into ParsedGLTFModel.materials; absent = the glTF default material
  primitives: { geometry: GeometryData; material?: number }[];
}

export interface ParsedGLTFModel extends Omit<GLTFModel, 'meshes'> {
  meshes: ParsedGLTFMesh[];
  // In first-use order, the order a material's index (and so its keys) has always followed
  materials: ParsedGLTFMaterial[];
}

/**
 * Read a document's default scene. `posed` keeps the node hierarchy of a model with neither
 * skin nor animation, for clips attached afterwards (extractGLTFRig).
 */
export function parseGLTFDocument(doc: Document, posed = false): ParsedGLTFModel {
  const root = doc.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  const meshes: ParsedGLTFMesh[] = [];
  const instances: GLTFMeshInstance[] = [];
  const meshIndices = new Map<Mesh, number>();
  const materials: ParsedGLTFMaterial[] = [];
  const materialIndices = new Map<Material, number>();
  const nodes = root.listNodes();
  const skins = root.listSkins();

  const meshNodes: Node[] = [];
  scene?.traverse((node) => {
    if (node.getMesh()) meshNodes.push(node);
  });

  for (const node of meshNodes) {
    const mesh = node.getMesh()!;
    let meshIndex = meshIndices.get(mesh);
    if (meshIndex === undefined) {
      const primitives = mesh.listPrimitives().map((primitive) => {
        const geometry = convertGLTFPrimitiveToGeometry(primitive);
        const mat = primitive.getMaterial();
        if (!mat) return { geometry };
        let material = materialIndices.get(mat);
        if (material === undefined) {
          material = materials.length;
          materials.push(readMaterial(mat));
          materialIndices.set(mat, material);
        }
        return { geometry, material };
      });
      meshIndex = meshes.length;
      meshes.push({
        name: mesh.getName(),
        primitives,
        ...readMorphWeights(mesh, primitives[0]?.geometry.morphTargets?.count ?? 0),
      });
      meshIndices.set(mesh, meshIndex);
    }

    // A skinned mesh is positioned by its joints alone — glTF 2.0 §3.7.3.2 requires
    // ignoring the transform of the node that references the skinned mesh.
    const skin = node.getSkin();
    const worldMatrix = skin ? mat4.create() : mat4.clone(node.getWorldMatrix());
    const skinIndex = skin ? skins.indexOf(skin) : undefined;
    instances.push({ meshIndex, worldMatrix, skinIndex, node: nodes.indexOf(node) });
  }

  return { ...extractGLTFRig(doc, posed), meshes, instances, materials };
}

function readMaterial(mat: Material): ParsedGLTFMaterial {
  const textures = {
    baseColorTexture: mat.getBaseColorTexture(),
    metallicRoughnessTexture: mat.getMetallicRoughnessTexture(),
    normalTexture: mat.getNormalTexture(),
    occlusionTexture: mat.getOcclusionTexture(),
    emissiveTexture: mat.getEmissiveTexture(),
  };
  const images: ParsedGLTFMaterial['images'] = {};
  for (const slot of GLTF_TEXTURE_SLOTS) {
    const image = textures[slot]?.getImage();
    // A copy: the image is a view into the document's buffer, which must not ride along
    if (image) images[slot] = { bytes: image.slice(), mimeType: textures[slot]!.getMimeType() };
  }
  return {
    name: mat.getName(),
    factors: {
      baseColorFactor: mat.getBaseColorFactor() as [number, number, number, number],
      metallicFactor: mat.getMetallicFactor(),
      roughnessFactor: mat.getRoughnessFactor(),
      emissiveFactor: mat.getEmissiveFactor() as [number, number, number],
      alphaMode: mat.getAlphaMode().toLowerCase() as AlphaMode,
      alphaCutoff: mat.getAlphaCutoff(),
      doubleSided: mat.getDoubleSided(),
      normalScale: mat.getNormalScale(),
      occlusionStrength: mat.getOcclusionStrength(),
    },
    images,
  };
}

// A mesh's morph targets are shared by its primitives (glTF 2.0 §3.7.2.2: every primitive of
// a morphed mesh has the same number of targets); targetNames is the de-facto extras
// convention the exporters (Blender, three.js) agree on.
function readMorphWeights(mesh: Mesh, count: number): Pick<GLTFMesh, 'weights' | 'targetNames'> {
  if (count === 0) return {};
  const defaults = mesh.getWeights();
  const weights = Float32Array.from({ length: count }, (_, t) => defaults[t] ?? 0);
  const names = (mesh.getExtras() as { targetNames?: unknown }).targetNames;
  const targetNames =
    Array.isArray(names) && names.length === count ? names.map(String) : undefined;
  return { weights, targetNames };
}

/**
 * Convert a glTF primitive to our interleaved GeometryData (pos+normal+uv) format.
 */
function convertGLTFPrimitiveToGeometry(primitive: Primitive): GeometryData {
  const position = primitive.getAttribute('POSITION');
  if (!position) {
    throw new Error('GLTF primitive missing POSITION attribute');
  }

  const normal = primitive.getAttribute('NORMAL');
  const uv0 = primitive.getAttribute('TEXCOORD_0');
  const uv1 = primitive.getAttribute('TEXCOORD_1');
  const uv2 = primitive.getAttribute('TEXCOORD_2');
  const uv3 = primitive.getAttribute('TEXCOORD_3');
  const color = primitive.getAttribute('COLOR_0');
  const joints = primitive.getAttribute('JOINTS_0');
  const weights = primitive.getAttribute('WEIGHTS_0');
  const tangent = primitive.getAttribute('TANGENT');
  const indices = primitive.getIndices();

  // Get arrays
  // Float attributes may be stored as normalized integers (COLOR_0 in u8/u16 from Blender's
  // exporter, KHR_mesh_quantization's normals, UVs and weights); getArray() would hand back
  // the raw integers, so every one is read through readAccessorFloats. The HGRP converter
  // bakes the outline's smooth normal into COLOR_0.
  const posArr = readAccessorFloats(position);
  const normalArr = normal ? readAccessorFloats(normal) : null;
  const uv0Arr = uv0 ? readAccessorFloats(uv0) : null;
  const uv1Arr = uv1 ? readAccessorFloats(uv1) : null;
  const uv2Arr = uv2 ? readAccessorFloats(uv2) : null;
  const uv3Arr = uv3 ? readAccessorFloats(uv3) : null;
  const colorArr = color ? readAccessorFloats(color) : null;
  const jointsArr = joints ? new Uint32Array(joints.getArray() as ArrayLike<number>) : null;
  const weightsArr = weights ? readAccessorFloats(weights) : null;
  const tangentArr = tangent ? readAccessorFloats(tangent) : null;
  const vertexCount = posArr.length / 3;

  // A primitive without indices is valid glTF (vertices are consumed sequentially, spec
  // 3.7.2.1); synthesize 0..n-1 so the renderer's indexed-only draw path still covers it.
  // Index width follows the source accessor: u32 stays u32, u8 widens to u16 (WebGPU has
  // no uint8 index format). The draw-time format is derived from the array type.
  const srcIndices = indices?.getArray();
  let indexArr: Uint16Array | Uint32Array;
  if (!srcIndices) {
    indexArr =
      vertexCount > 0x10000
        ? Uint32Array.from({ length: vertexCount }, (_, i) => i)
        : Uint16Array.from({ length: vertexCount }, (_, i) => i);
  } else if (srcIndices instanceof Uint32Array) {
    indexArr = new Uint32Array(srcIndices);
  } else {
    indexArr = new Uint16Array(srcIndices as ArrayLike<number>);
  }

  // Calculate vertex stride for GLTF format
  // GLTF vertex layout: pos(3) + normal(3) + uv0(2) + uv1(2) + color(4) + joints(4) + weights(4) + tangent(4) + uv2(2) + uv3(2)
  // All attributes must be present with default values if not provided
  const stride = GLTF_VERTEX_FLOATS;

  const vertices = new Float32Array(vertexCount * stride);
  // JOINTS_0 is declared uint32x4 in the vertex layout, so its four slots must carry the
  // integer BIT PATTERN, not a float conversion — writing 5 through the Float32Array view
  // stores 0x40A00000 and the shader reads joint 1084227584. Same buffer, integer view.
  const verticesAsU32 = new Uint32Array(vertices.buffer);

  for (let i = 0; i < vertexCount; i++) {
    const pi = i * 3;
    const ui = i * 2;
    const ci = i * 4;
    let vi = i * stride;

    // Position (3 floats) - always present
    vertices[vi++] = posArr[pi];
    vertices[vi++] = posArr[pi + 1];
    vertices[vi++] = posArr[pi + 2];

    // Normal (3 floats) - use actual data or default (0, 1, 0)
    if (normalArr) {
      vertices[vi++] = normalArr[pi];
      vertices[vi++] = normalArr[pi + 1];
      vertices[vi++] = normalArr[pi + 2];
    } else {
      vertices[vi++] = 0.0;
      vertices[vi++] = 1.0;
      vertices[vi++] = 0.0;
    }

    // UV0 (2 floats) - use actual data or default (0, 0)
    if (uv0Arr) {
      vertices[vi++] = uv0Arr[ui];
      vertices[vi++] = uv0Arr[ui + 1];
    } else {
      vertices[vi++] = 0.0;
      vertices[vi++] = 0.0;
    }

    // UV1 (2 floats) - use actual data or default (0, 0)
    if (uv1Arr) {
      vertices[vi++] = uv1Arr[ui];
      vertices[vi++] = uv1Arr[ui + 1];
    } else {
      vertices[vi++] = 0.0;
      vertices[vi++] = 0.0;
    }

    // Color (4 floats) - use actual data or default (1, 1, 1, 1)
    if (colorArr) {
      const colorStride = colorArr.length / vertexCount;
      if (colorStride === 3) {
        vertices[vi++] = colorArr[ci];
        vertices[vi++] = colorArr[ci + 1];
        vertices[vi++] = colorArr[ci + 2];
        vertices[vi++] = 1.0; // default alpha
      } else if (colorStride === 4) {
        vertices[vi++] = colorArr[ci];
        vertices[vi++] = colorArr[ci + 1];
        vertices[vi++] = colorArr[ci + 2];
        vertices[vi++] = colorArr[ci + 3];
      } else {
        vertices[vi++] = 1.0;
        vertices[vi++] = 1.0;
        vertices[vi++] = 1.0;
        vertices[vi++] = 1.0;
      }
    } else {
      vertices[vi++] = 1.0;
      vertices[vi++] = 1.0;
      vertices[vi++] = 1.0;
      vertices[vi++] = 1.0;
    }

    // Joints (4 uints, written through the integer view - see verticesAsU32 above)
    if (jointsArr) {
      verticesAsU32[vi++] = jointsArr[ci];
      verticesAsU32[vi++] = jointsArr[ci + 1];
      verticesAsU32[vi++] = jointsArr[ci + 2];
      verticesAsU32[vi++] = jointsArr[ci + 3];
    } else {
      verticesAsU32[vi++] = 0;
      verticesAsU32[vi++] = 0;
      verticesAsU32[vi++] = 0;
      verticesAsU32[vi++] = 0;
    }

    // Weights (4 floats) - use actual data or default (1, 0, 0, 0)
    if (weightsArr) {
      vertices[vi++] = weightsArr[ci] || 0;
      vertices[vi++] = weightsArr[ci + 1] || 0;
      vertices[vi++] = weightsArr[ci + 2] || 0;
      vertices[vi++] = weightsArr[ci + 3] || 0;
    } else {
      vertices[vi++] = 1.0;
      vertices[vi++] = 0.0;
      vertices[vi++] = 0.0;
      vertices[vi++] = 0.0;
    }

    // Tangent (4 floats) - use actual data or default (1, 0, 0, 1)
    if (tangentArr) {
      vertices[vi++] = tangentArr[ci] || 1;
      vertices[vi++] = tangentArr[ci + 1] || 0;
      vertices[vi++] = tangentArr[ci + 2] || 0;
      vertices[vi++] = tangentArr[ci + 3] || 1; // handedness
    } else {
      vertices[vi++] = 1.0;
      vertices[vi++] = 0.0;
      vertices[vi++] = 0.0;
      vertices[vi++] = 1.0;
    }

    // UV2 and UV3 (2 floats each) - use actual data or default (0, 0)
    vertices[vi++] = uv2Arr ? uv2Arr[ui] : 0.0;
    vertices[vi++] = uv2Arr ? uv2Arr[ui + 1] : 0.0;
    vertices[vi++] = uv3Arr ? uv3Arr[ui] : 0.0;
    vertices[vi++] = uv3Arr ? uv3Arr[ui + 1] : 0.0;
  }

  // Calculate bounds
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (let i = 0; i < posArr.length; i += 3) {
    const x = posArr[i];
    const y = posArr[i + 1];
    const z = posArr[i + 2];
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }

  // Determine vertex format based on available attributes
  // GLTF models should use 'gltf' format to support all GLTF vertex attributes
  const vertexFormat: VertexFormat = 'gltf';

  // GLTF format always includes all vertex attributes (with defaults if not provided)
  // Set all GLTF vertex attribute flags
  const vertexAttributes = GLTF_VERTEX_ATTRIBUTES;

  const geometry: GeometryData = {
    vertices,
    indices: indexArr,
    vertexCount,
    indexCount: indexArr.length,
    vertexFormat,
    primitiveType: 'triangle-list',
    bounds: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
    // Add vertex attributes for pipeline creation
    vertexAttributes,
    morphTargets: readMorphTargets(primitive, vertexCount),
  };

  return geometry;
}

// TANGENT deltas (glTF allows them) are not read: the tangent frame of a morphed vertex keeps
// its rest orientation, which the small offsets of a face morph do not visibly disturb.
function readMorphTargets(
  primitive: Primitive,
  vertexCount: number,
): GeometryMorphTargets | undefined {
  const targets = primitive.listTargets();
  if (targets.length === 0) return undefined;
  const deltas = new Float32Array(targets.length * vertexCount * 8);
  targets.forEach((target, t) => {
    const position = target.getAttribute('POSITION');
    const normal = target.getAttribute('NORMAL');
    const positionArr = position ? readAccessorFloats(position) : null;
    const normalArr = normal ? readAccessorFloats(normal) : null;
    for (let i = 0; i < vertexCount; i++) {
      const o = (t * vertexCount + i) * 8;
      if (positionArr) deltas.set(positionArr.subarray(i * 3, i * 3 + 3), o);
      if (normalArr) deltas.set(normalArr.subarray(i * 3, i * 3 + 3), o + 4);
    }
  });
  return { count: targets.length, deltas };
}
