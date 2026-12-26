import type { CookedGarment, CookedWardrobeIndex } from '@ecs/wardrobe/cooked';
import type { FigureGrid, FigureShape } from '@ecs/wardrobe/figure';
import type { Outfit, WardrobeBody, WardrobeStance } from '@ecs/wardrobe/outfit';
import type { HGRPPreset } from './preset';

export const HGRP_WARDROBE_SCHEMA = 1;
export const HGRP_WARDROBE_COOK = 'hgrp-cook wardrobe';

export interface HGRPSkinEdge {
  color: readonly [number, number, number];
  scale: number;
}

/**
 * How a character differs from the body its skeleton's characters share, which it wears the
 * wardrobe on. `skin`: its skin's colour, linear, as the ratio to the shared body's over the
 * places both show, times that body's (the `skinTone` of its preset). `shape`: its outline.
 * `edge`: what its skin is tinted toward where it turns from the view, as its materials have it
 * (`_SDFRimColor`, `_SkinRimOffScale`).
 */
export interface HGRPFigure {
  skin?: { tone: readonly [number, number, number] };
  shape?: FigureShape;
  edge?: HGRPSkinEdge;
}

/**
 * A character as a body a wardrobe is worn on (`<character>/wardrobe.json`). `rig`: the wardrobe
 * that fits it (`_wardrobe/<rig>/`), shared by every character whose joints stand alike and whose
 * neck ends in the same ring. `body`: the mesh nodes that are its body and its own clothes; its
 * head, hair and what it carries are none of a wardrobe's.
 */
export interface HGRPWardrobeBody {
  schemaVersion: number;
  rig: string;
  body: WardrobeBody;
  // Its body skin's colour, linear: the mean of its base colour map where the body shows
  skinTone?: readonly [number, number, number];
  // The same where its neck ends, a skin being lighter or darker from place to place: what a
  // base body's neck is matched to
  neckTone?: readonly [number, number, number];
  neckTones?: HGRPNeckTones;
  // How the base body ends in its own neck; absent, as in that of its rig
  neck?: HGRPWardrobeNeck;
  // The colour of its face: what skin in the place of its own is drawn in
  faceTone?: readonly [number, number, number];
  figure?: HGRPFigure;
  // The mesh nodes that are its hair: what another's hair is worn in place of. `triangles`: a bit
  // for each triangle of a node that is hair only in part, low bit first (a tail in one mesh
  // with the hair)
  hair?: readonly { node: string; triangles?: string }[];
  // The mesh nodes its own garments are cut from, whole or in part: on a base body the garments
  // are drawn in their place
  cut?: readonly string[];
  // Of a body whose mesh goes on over the back of the head, the triangles that are head (a bit
  // each, as `hair`): on a base body, whose neck is cut where they end, they stay with the face
  head?: readonly { node: string; triangles: string }[];
  // It is a build's base body standing as a character: no head, no clothes, the
  // complete body the rig's items are worn on
  base?: boolean;
}

/**
 * A skin's colour where its neck ends, linear, at the front and at the back: under the chin it is
 * often another than at the nape. Between the two it goes over by how far forward it is.
 */
export interface HGRPNeckTones {
  front: readonly [number, number, number];
  back: readonly [number, number, number];
}

/**
 * How the body of a build ends in the ring a rig's heads begin at. `hides`: a bit for each triangle
 * of the body above the ring; `vertices` (uint32) of its mesh node `node` lie and face as `places`
 * has them (float32: a place and a normal each) on this rig. `tone`: the body's skin there, as
 * `neckTone`, and `tones` as `neckTones`, the back at the first z of `depth` and the front at the
 * second; it goes over into the wearer's by `shares`, a byte for
 * each of the vertices `toned` (uint32), 255 wholly the wearer's. Absent, the body's tone stays its
 * own to the ring.
 */
export interface HGRPWardrobeNeck {
  node: string;
  hides: string;
  vertices: string;
  places: string;
  tone?: readonly [number, number, number];
  tones?: HGRPNeckTones;
  depth?: readonly [number, number];
  toned?: string;
  shares?: string;
}

/**
 * The chest of another model for a base body: how far out its trunk goes to have that outline, as
 * FigureContour, int16 little-endian base64 in 0.1 mm. `worn`: the same for what is worn on it,
 * which hangs from the chest where the body goes in under it; absent, as the body. `slide`: how
 * far up the trunk both go, which draws the fold under the chest to where this one has it; absent,
 * not at all.
 */
export interface HGRPWardrobeChest {
  id: string;
  // How far it stands out over the ribs under it, metres: what it is told from the others by
  depth?: number;
  stations: number;
  sectors: number;
  offsets: string;
  worn?: string;
  slide?: string;
}

/** A model of a rig's catalog. `home`: the wardrobe's folder with its preset, where not the rig's. */
export interface HGRPWardrobeSource {
  id: string;
  home?: string;
}

/**
 * A rig's catalog (`_wardrobe/<rig>/index.json`). `base`: the rig's base body, the model of the
 * wardrobe that is the complete body its characters wear the items on; a character then keeps
 * its head and wears its own clothes as items like any other's. A rig without one wears items
 * over the character's own body and clothes.
 */
export interface HGRPWardrobeIndex extends CookedWardrobeIndex {
  sources: readonly HGRPWardrobeSource[];
  base?: {
    source: string;
    shape: WardrobeBody;
    // How a character stands on the body's bare feet
    stance?: WardrobeStance;
    // Where the parts a figure has (HGRPFigure.shape) lie on the rig's skeleton
    grid?: FigureGrid;
    neck?: HGRPWardrobeNeck;
    // The chests it can be given, each in the catalog as an item of slot `chest`
    chests?: readonly HGRPWardrobeChest[];
    // By slot, the item that takes the place of a piece of the body nobody has changed (feet of
    // finer make than its own)
    parts?: Outfit;
  };
}

/**
 * A model of a wardrobe (`_wardrobe/<rig>/<id>/preset.json`): bound to the rig's joints, shaded
 * by HGRP materials whatever game it came from, worn as its garments.
 */
export interface HGRPWardrobePreset extends HGRPPreset {
  garments: readonly CookedGarment[];
  // The folder of the wardrobe that has the model and its textures, where that is not this rig's:
  // the rig of a character of the same skeleton, or of the bodies of the builds
  model?: string;
  // The rig whose folder has the model, where only the materials are this rig's own
  geometry?: string;
  // The textures its materials name -> their files in `_wardrobe/textures/`
  textures: Readonly<Record<string, string>>;
  // Its own skin's colour as `HGRPWardrobeBody.skinTone`, where it shows skin
  skinTone?: readonly [number, number, number];
  // The skin of the character of another game its garments are of, linear, as that game draws it
  ownerTone?: readonly [number, number, number];
  // The figure its garments were made on: of the character they are cut from, or of the body
  // they come from
  figure?: HGRPFigure;
  // Its skin where its neck ends, of a base body: `neckTone` of the body it is worn under
  neckTone?: readonly [number, number, number];
  neckTones?: HGRPNeckTones;
  // How the base body ends under its face, on the body this model is fitted to; absent, as under
  // the wearer's own
  neck?: HGRPWardrobeNeck;
  // The wearer's skin where this model meets it, of a model fitted to one character: what its
  // skin is matched to in place of the wearer's tone over its whole body
  wearerTone?: readonly [number, number, number];
  // How the joints of its own chains move, by joint name, where its game says: shares per
  // 1/90 s, degrees, metres, m/s² downward (the animation package's JointSettings)
  chains?: Readonly<Record<string, HGRPChainJoint>>;
}

export interface HGRPChainJoint {
  restore?: number;
  drag?: number;
  clampAngle?: number;
  radius?: number;
  worldMove?: number;
  worldRotation?: number;
  gravity?: number;
}

export const hgrpWardrobeIndexPath = (rig: string) => `_wardrobe/${rig}/index.json`;

export function hgrpWardrobeFiles(rig: string, id: string) {
  const dir = `_wardrobe/${rig}/${id}`;
  return {
    model: `${dir}/${id}.glb`,
    preset: `${dir}/preset.json`,
    cloth: `${dir}/cloth.json`,
  };
}

/** The file of a texture that a preset's `textures` names. */
export const hgrpWardrobeTexture = (file: string) => `_wardrobe/textures/${file}`;

/** Who reads the textures of model `id`, on whatever rig (HGRPAssetManifest.readers). */
export const hgrpWardrobeReader = (id: string) => `_wardrobe/${id}`;
