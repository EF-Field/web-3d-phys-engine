import type { UnitySamplerState } from '@renderer/webGPU/core/TextureManager';

// The cooked character set (hgrp-cook `scripts/wuwa/`, contract version 3): the kb's
// design/wuwa-assets/cooked-contract.md. The material records take hgrp's preset shape (shader,
// textures, samplers, floats, colors, keywords), so values are read by the same names the
// calibration tooling uses. Every path is relative to the set's root, two levels above a
// model's URL.

export const WUWA_PRESET_VERSION = 3;

/** A glb section: a mesh node drawn with each of its passes in turn, in UE's order. */
export interface WuwaSection {
  index: number;
  // The glb mesh node: `<section>_<slot>`, and `__<part>` after it in a model cut into parts
  node: string;
  // In a model cut into parts: the node of the uncut section it is a piece of
  source?: string;
  // Material slots: the section's own first (the glb material's name), then its extra slots
  passes: string[];
  castShadow: boolean;
  morphTargets?: number;
}

/**
 * What a pass is (slot prefix first, else the base material): the main pass (MI_), the outline
 * hull (OL_), a stencil write (HET), the hair drawn again over the stencil (HETA_), the bangs'
 * shadow on the face (FS_).
 */
export type WuwaPassKind = 'main' | 'outline' | 'stencil' | 'hairThrough' | 'faceShadow';

/** A slot's texture sampler state, as hgrp's (Unity enums) and its color space. */
export interface WuwaPresetSampler extends UnitySamplerState {
  colorSpace?: 'sRGB' | 'linear';
}

/** The material's own render state, as UE's material carries it. */
export interface WuwaMaterialState {
  shadingModel: string;
  blendMode: string;
  twoSided: boolean;
  alphaCutoff: number;
}

/** One material slot, its values resolved over its base material's defaults by the cook. */
export interface WuwaPresetMaterial {
  // The UE material's object path (`/Game/.../MI_X.MI_X`)
  source?: string;
  // The base material (`M_Char_Com`, `M_CharacterOutline`, ...)
  shader: string;
  kind: WuwaPassKind;
  state: WuwaMaterialState;
  renderQueue?: number;
  // UE texture parameter -> file
  textures: Readonly<Record<string, string>>;
  samplers?: Readonly<Record<string, WuwaPresetSampler>>;
  floats: Readonly<Record<string, number>>;
  // RGBA
  colors: Readonly<Record<string, readonly number[]>>;
  // The static switches set on; `keywordsOff` those set off. A switch in neither keeps the
  // family's default (from the shader dump): the cook does not carry the bases' defaults.
  keywords?: readonly string[];
  keywordsOff?: readonly string[];
}

/**
 * What a swap puts in a slot: a variant by name (`variants`), the material of another slot of the
 * character, or a shared effect material the cook does not carry (skipped).
 */
export type WuwaSwapTarget = string | { slot: string } | { external: string };

/**
 * A material controller that replaces slot materials (UE's MaterialController data): the kb's
 * design/wuwa-assets/cooked-contract.md §3b.
 */
export interface WuwaMaterialSwap {
  controller: string;
  apply: 'ReplaceBaseMaterials' | 'ReplaceMaterial';
  dataType: 'Timeline' | 'Runtime' | 'Manual';
  // Seconds: when the swap takes over after its trigger, how long a loop of it lasts, and when it
  // ends (0: it holds until it is reverted)
  time: { start: number; loop: number; end: number };
  // Not swapped back when it ends
  keep: boolean;
  // Slot -> what it draws while the swap holds
  slots: Readonly<Record<string, WuwaSwapTarget>>;
  // The kinds of source that set it off (an anim sequence, the config database, ...)
  triggers: readonly string[];
}

/** `<id>/preset.json`. */
/** A name in the languages the game ships it in. */
export interface WuwaLocalizedName {
  en?: string;
  zh?: string;
}

/**
 * A node a garment draws. `when` is told of the whole character: a garment's kind is on when one
 * of that kind is worn, whichever model's, and `ownShoes` when the shoes worn are this model's.
 * `bodyTriangles` (a stocking's): the body triangle under each of the node's triangles, a
 * little-endian uint16 each in base64, 65535 for none; what another model's shoes hide of the
 * body they hide of the stocking by it.
 */
export interface WuwaGarmentNode {
  node: string;
  when?: WuwaPartCondition;
  bodyTriangles?: string;
}

/**
 * A garment of a wardrobe model: a kind (`top`, `skirt`, `shoes`, `hair`, `face`), the nodes it
 * draws, the body triangles it hides (`hides`: a bit a triangle of WuwaBody's count, low bit
 * first, in base64) and the body's underwear it stands in for (WuwaBody node regions).
 */
export interface WuwaGarment {
  id: string;
  nodes: readonly WuwaGarmentNode[];
  hides?: string;
  replaces?: readonly string[];
  // The share of each region of the body it covers
  covers?: Readonly<Record<string, number>>;
}

/**
 * A body type's wardrobe (`_wardrobe/<body type>/index.json`): the catalog of what can be worn on
 * its body. A source is a wardrobe model (`_wardrobe/<body type>/<id>/`), an item one garment of
 * one (`slot`: the garment's kind), read from the model's preset.json when it is worn.
 */
export interface WuwaWardrobeIndex {
  schemaVersion: number;
  sources: readonly {
    id: string;
    name: WuwaPreset['displayName'] | null;
    skin: WuwaPreset['skin'] | null;
  }[];
  // `occupies`: the other slots an item fills (WardrobeEntry.occupies)
  items: readonly { id: string; slot: string; source: string; occupies?: readonly string[] }[];
}

/** A body's triangles: `triangles` in all, each node's a run from `firstTriangle` in the node's own order. */
export interface WuwaBody {
  triangles: number;
  nodes: readonly {
    node: string;
    region: string;
    triangles: number;
    firstTriangle: number;
  }[];
}

/** The outfit a cooked model is: its skin id, whether it is the one the character starts in. */
export interface WuwaSkin {
  id: string;
  default: boolean;
  name?: WuwaLocalizedName;
}

export interface WuwaPortraitFile {
  file: string;
  width: number;
  height: number;
}

export interface WuwaPreset {
  schemaVersion: number;
  character: string;
  displayName?: WuwaLocalizedName;
  skin?: WuwaSkin;
  // The rig's head joint by node name: the frame the face and eye shade in
  headJoint?: string;
  // The character's exported UI portraits by kind, each a PNG by path below the asset root
  portraits?: Partial<Record<'head' | 'headCircle' | 'card', WuwaPortraitFile>>;
  sections: WuwaSection[];
  materials: Readonly<Record<string, WuwaPresetMaterial>>;
  // Materials no slot starts with, which a swap puts in one, by UE asset name
  variants?: Readonly<Record<string, WuwaPresetMaterial>>;
  materialSwaps?: readonly WuwaMaterialSwap[];
  // The skeleton's sockets; absent from a preset cooked before them
  sockets?: readonly WuwaSocket[];
  // The body type whose rig the model is on: models of one body type can exchange slots
  bodyType?: string;
  // The face as the shader sees it (texture times SkinColor), linear RGB
  skinTone?: readonly [number, number, number];
  // What a viewer may show and hide of the model; absent from a preset cooked before them
  parts?: readonly WuwaPart[];
  // What closes the openings hidden parts leave; only in a model cut into parts
  fills?: readonly WuwaFill[];
  // Only in the complete body of a body type, which its wardrobe's garments are worn on: its
  // nodes in the order its triangles are counted in (what a garment hides is told by that count)
  body?: WuwaBody;
  // Only in a model of a wardrobe (`_wardrobe/<body type>/<id>/`): the model as garments worn on
  // its body type's complete body
  garments?: readonly WuwaGarment[];
  // The model each slot is from, in a model put together from several of one body type
  assembly?: { slots: Readonly<Record<WuwaSlot, string>> };
  // Models carried on the character: weapons, the hulu, outfit meshes of their own
  attachments?: readonly WuwaAttachment[];
  // The weapons and props that are the character's own whatever weapon is equipped
  fixedProps?: readonly WuwaFixedProp[];
  // In an attachment's own preset: which mesh it is
  attachment?: WuwaAttachmentIdentity;
}

/**
 * A UE skeleton socket: a frame below a bone, in the model's frame conventions (glTF axes,
 * metres), relative to the bone.
 */
export interface WuwaSocket {
  name: string;
  bone: string;
  translation: readonly [number, number, number];
  // xyzw
  rotation: readonly [number, number, number, number];
  scale: readonly [number, number, number];
}

/** What is exchanged between models as one: every part of a slot comes from the same outfit. */
export type WuwaSlot = 'outfit' | 'face' | 'hair' | 'shoes';

/** Parts by id and whether each has to be on: `{ shoes: false, stockings: true }`. */
export type WuwaPartCondition = Readonly<Record<string, boolean>>;

/** A glb mesh node a part or a fill draws, with all its passes. */
export interface WuwaPartNode {
  node: string;
  slot?: WuwaSlot;
  // Drawn only while every part it names is as it says, besides its own part being on
  when?: WuwaPartCondition;
  // In a model assembled from several outfits: the one the node came from
  from?: string;
}

/**
 * A piece of the model shown and hidden as one. In a model cut into parts it is a semantic part
 * (`hair`, `shoes`, `skirt`); in any other, one section.
 */
export interface WuwaPart {
  id: string;
  nodes: readonly WuwaPartNode[];
  // False where hiding it would open the body, or where other passes depend on it being drawn
  // (the face and eyes: stencil, face shadow)
  hideable: boolean;
}

/**
 * Geometry for what a hidden part leaves open (scalp, bare feet, bare legs, shorts): it belongs
 * to no part and is drawn while its condition holds.
 */
export interface WuwaFill extends WuwaPartNode {
  when: WuwaPartCondition;
}

/**
 * What a character carries: its weapon, the hulu on its waist, the other mesh components of its
 * world blueprint (props), and meshes of its outfit's own.
 */
export type WuwaAttachmentKind = 'weapon' | 'hulu' | 'prop' | 'extra';

/**
 * Where a rigid attachment rides: on a socket of the character (WuwaSocket) or a bone, else on
 * the character's origin, moved by its own transform in that frame (glTF axes, metres).
 */
export interface WuwaAttachmentPlacement {
  bone?: string;
  socket?: string;
  translation?: readonly [number, number, number];
  // xyzw
  rotation?: readonly [number, number, number, number];
  scale?: readonly [number, number, number];
}

/** A weapon's two places: in hand (the attachment's own placement) and put away. */
export interface WuwaAttachmentStates {
  drawn: WuwaAttachmentPlacement;
  sheathed: WuwaAttachmentPlacement;
}

/**
 * A model the character carries (cooked-contract.md §3 `attachments[]`). Skinned, its bones are
 * the character's and it is posed with them by name, at the character's origin; otherwise it is
 * carried rigidly where its placement says.
 */
export interface WuwaAttachment extends WuwaAttachmentPlacement {
  // Unique among the character's attachments
  id: string;
  kind: WuwaAttachmentKind;
  // The UE mesh asset
  mesh: string;
  // Paths below the set's root: its glb and its own preset.json (shared by every character
  // that carries the same mesh)
  model: string;
  preset: string;
  skinned: boolean;
  // Whether the game draws it on the character outside a skill: a weapon only in a fight, the
  // hulu unless the outfit hides it, a component unless it is hidden in game
  shown: boolean;
  states?: WuwaAttachmentStates;
  // How the default weapon was picked: the character's signature weapon, the best of its trial
  // line-ups, or the new player's; absent for an outfit's own weapon skin
  basis?: 'signature' | 'trial' | 'starter';
  // The blueprint component's tags
  tags?: readonly string[];
  // Its own clips' clips/index.json, by path below the set's root; absent for a mesh without any
  clips?: string;
  // What it plays of them; absent: it stands in its bind pose
  motion?: WuwaMotion;
}

/** What a weapon or prop plays itself (cooked-contract.md §3 `motion`). */
export interface WuwaMotion {
  // While nothing below says otherwise; a weapon's state between attacks, in hand or put away
  rest?: WuwaOwnPlay;
  // Under the character's own clips, by name
  byBodyAnim?: Readonly<Record<string, WuwaOwnPlay>>;
  // A weapon's: every state of its blueprint's machine, by the blueprint's name for it
  states?: Readonly<Record<string, WuwaOwnPlay>>;
}

/** Clips of the mesh's own one after another, over and over. */
export interface WuwaOwnPlay {
  segments: readonly {
    // Null: the bind pose (the sequence moves none of the mesh's bones)
    clip: string | null;
    // Seconds into the play. Default 0
    start?: number;
    // The part of the clip played, in its seconds. Default: the whole clip
    clipStart?: number;
    clipEnd?: number;
    // Default 1
    rate?: number;
    loops?: number;
  }[];
}

/**
 * A weapon or prop that is the character's own (a mesh under `Weapon/Prop/Role/`): its model does
 * not change with the weapon equipped. It is carried as an attachment is, its id the blueprint
 * component's name where a component holds it, the same as that component's `attachments` row, or
 * `<component>:<mesh>@<socket>` for what another of the character's blueprints puts in it.
 */
export interface WuwaFixedProp extends WuwaAttachment {
  // What draws it: a component of the blueprint that animations show and hide, or an effect an
  // animation spawns
  by: 'component' | 'effect';
  // Whether a battle animation uses it
  battle: boolean;
  // The animations that bring it out, as UE package paths
  battleAnims: readonly WuwaBattleAnim[];
  otherAnims: readonly string[];
  // An effect's: the clips that spawn it. Its own placement is the first one's
  plays?: readonly WuwaPropPlay[];
}

/** One spawn of an effect's prop: when in the clip, and its transform on the prop's bone. */
export interface WuwaPropPlay {
  // By name, as clips/index.json lists it
  clip: string;
  // Seconds; without a duration it lasts to the clip's end
  start: number;
  duration?: number;
  translation?: readonly [number, number, number];
  rotation?: readonly [number, number, number, number];
  scale?: readonly [number, number, number];
  // What the prop plays itself meanwhile, and the UE name of that animation; without `own` it is
  // drawn in its bind pose
  own?: WuwaOwnPlay;
  ownAnim?: string;
}

/** A battle animation using a fixed prop, and whether it hides the equipped weapon meanwhile. */
export interface WuwaBattleAnim {
  anim: string;
  hidesEquippedWeapon: boolean;
}

/** What an attachment's own preset.json adds to the v2 shape. */
export interface WuwaAttachmentIdentity {
  id: string;
  kind: WuwaAttachmentKind;
  meshClass: string;
}
