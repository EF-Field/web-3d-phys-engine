import { skinToneRatio } from '@ecs/wardrobe/skin';
import type { HGRPPresetMaterial } from '../formats/preset';
import type { HGRPSkinEdge } from '../formats/wardrobe';

/**
 * The joints every model of a rig's wardrobe has and the character with them: its main skeleton.
 * A wardrobe model's other joints (a skirt's chain) are its own.
 */
export const followsHGRPBody = (joint: string): boolean =>
  joint === 'Root' || joint.startsWith('Bip001');

/** Those and the joints of a face, which every face of the set has by the same names. */
export const followsHGRPFace = (joint: string): boolean =>
  followsHGRPBody(joint) || joint.endsWith('Joint');

const SKIN_SHADER = 'HGRP/CharacterNPR_Skin';

export const isHGRPSkin = (material: HGRPPresetMaterial): boolean =>
  material.shader === SKIN_SHADER;

const RIM_COLOR = '_SDFRimColor';
const RIM_SCALE = '_SkinRimOffScale';

/** The edge (HGRPFigure.edge) of the first body skin of `materials`. */
export function hgrpSkinEdge(
  materials: Readonly<Record<string, HGRPPresetMaterial>>,
): HGRPSkinEdge | undefined {
  const skin = Object.values(materials).find(hasEdge);
  if (!skin) return undefined;
  const [r, g, b] = skin.colors[RIM_COLOR];
  return { color: [r, g, b], scale: skin.floats[RIM_SCALE] };
}

/** A skin material with `edge` for its own; a face keeps the one its own maps place. */
export function withHGRPSkinEdge(
  material: HGRPPresetMaterial,
  edge: HGRPSkinEdge | undefined,
): HGRPPresetMaterial {
  if (!edge || !hasEdge(material)) return material;
  return {
    ...material,
    floats: { ...material.floats, [RIM_SCALE]: edge.scale },
    colors: { ...material.colors, [RIM_COLOR]: [...edge.color, 1] },
  };
}

const hasEdge = (material: HGRPPresetMaterial): boolean =>
  isHGRPSkin(material) &&
  !material.textures._SDFMask &&
  material.colors[RIM_COLOR] !== undefined &&
  material.floats[RIM_SCALE] !== undefined;

const encoded = (linear: number) =>
  linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;

/**
 * A skin material's `_BaseColor` that shows `skin`, a worn model's own skin tone, as `wearer`'s:
 * the material's own colour times the ratio of the two tones. `_BaseColor` is a display-encoded
 * colour (render/material/primitives.ts) and the tones are linear, so the ratio is encoded.
 */
export function hgrpSkinMatch(
  baseColor: readonly number[],
  wearer: readonly number[],
  skin: readonly number[],
): [number, number, number, number] {
  const ratio = skinToneRatio(wearer, skin);
  const channel = (k: number) => (baseColor[k] ?? 1) * encoded(ratio[k]);
  return [channel(0), channel(1), channel(2), baseColor[3] ?? 1];
}
