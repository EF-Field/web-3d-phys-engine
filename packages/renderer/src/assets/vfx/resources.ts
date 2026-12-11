import type { ParticleBatch } from '../../frame/types';
import type { GeometryData } from '../../geometry/GeometryFactory';
import type { FamilyMaterialDescriptor } from '../../material/types';
import type { EntityVfx } from './entityTypes';

export type ParticleMaterial = ParticleBatch['material'];

/** A shape mesh's vertex data, in the engine frame (the cooked glb). */
export interface ParticleShapeMesh {
  positions: Float32Array; // xyz per vertex
  normals?: Float32Array; // xyz per vertex
  colors?: Float32Array; // rgba linear per vertex
  indices?: Uint16Array | Uint32Array; // triangle list; absent = non-indexed
}

/** What the effect's renderers draw with, resolved when it loads: the simulation loads nothing. */
export interface ParticleEffectResources {
  // By VfxRenderer.material name
  materials: Record<string, { material: ParticleMaterial; materialKey: string }>;
  // Optional material-family perceptual fade curve applied to particle/trail alpha in [0, 1].
  fadeAlpha?: (alpha: number, material: ParticleMaterial) => number;
  // By mesh file (VfxRenderer.mesh): each submesh's geometry a mesh-mode batch draws, under its
  // geometry identity (ParticleBatch.meshGeometryId / meshGeometry)
  meshes?: Record<string, { geometryId: string; geometry: GeometryData }[]>;
  // By mesh file (VfxShape.mesh): vertex data for mesh-shape emission
  shapeMeshes?: Record<string, ParticleShapeMesh>;
  // By texture file (VfxShape.texture): decoded RGBA pixel grid for shape:texture emission
  shapeTextures?: Record<string, { width: number; height: number; data: Uint8ClampedArray }>;
  // By texture file (e.g. VfxBWFlash.flashTexture / maskTexture): registered AssetRegistry
  // texture asset IDs so post-process passes can resolve GPU textures without loading on demand.
  textures?: Record<string, string>;
  // The effect's drawable mesh renderers (VfxEffect.meshRenderers[renderer]), each a registered
  // glTF model asset carrying the renderer's mesh with its materials; EffectMeshSystem draws
  // them. A renderer left out is not drawn.
  meshRenderers?: { renderer: number; assetId: string }[];
}

/** A cooked entity render VFX with what it draws with, ready to play. */
export interface EntityRenderVfxAsset {
  effect: EntityVfx;
  // An additive effect's material; without one the effect draws nothing
  overlay?: { materialKey: string; material: FamilyMaterialDescriptor };
  // A dissolve effect's _DissolveTex
  dissolveTexture?: string;
  // An afterimage effect's ghost materials (main body, optional depth-only pre-pass, and
  // optional inverted-hull outline); without `capture` the effect draws nothing
  capture?: { materialKey: string; material: FamilyMaterialDescriptor };
  captureDepthOnly?: { materialKey: string; material: FamilyMaterialDescriptor };
  captureOutline?: { materialKey: string; material: FamilyMaterialDescriptor };
}
