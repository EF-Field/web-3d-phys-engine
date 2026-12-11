import type { UnitySamplerState } from '@renderer/webGPU/core/TextureManager';

// A slot's texture as the export describes it: the Texture2D's sampler settings and its import
// color space (`sRGB`: the texels are display-encoded and decode to linear when sampled).
export interface HGRPPresetSampler extends UnitySamplerState {
  colorSpace?: 'sRGB' | 'linear';
}

// Shape of preset.json produced by hgrp-cook material-preset (schemaVersion 1).
export interface HGRPPresetMaterial {
  shader: string; // e.g. 'HGRP/CharacterNPR_Skin'
  textures: Record<string, string>; // HGRP slot name -> texture filename
  // HGRP slot name -> a texture published as its texels (an effect's VAT maps), in place of a
  // file in `textures`
  rawTextures?: Record<string, HGRPPresetRawTexture>;
  // HGRP slot name -> the slot's texture's own sampler state (Texture2D m_TextureSettings)
  samplers?: Record<string, HGRPPresetSampler>;
  floats: Record<string, number>;
  ints: Record<string, number>;
  colors: Record<string, number[]>; // rgba tuples
  // The material object's own render state as the export carries it: the shader keywords the
  // material compiles in, its custom render queue, the passes it disables and its tag map. The
  // keywords select the static subsystems that have no gate float (render/material/subsystems.ts);
  // the rest is carried for the record — the engine derives the same facts from the gates and
  // _SurfaceType.
  keywords?: string[];
  renderQueue?: number;
  disabledPasses?: string[];
  tags?: Record<string, string>;
}

/** RGBA half floats, rows top down, at `file` under the library (`vat/<name>.bin`). */
export interface HGRPPresetRawTexture {
  file: string;
  width: number;
  height: number;
}

export interface HGRPPreset {
  schemaVersion: number;
  character: string;
  // The rig's head joint, by node name: the object frame of the materials that shade in the
  // head's frame (hgrpResolveObjectFrame). Absent for a model without a head.
  headJoint?: string;
  materials: Record<string, HGRPPresetMaterial>;
}
