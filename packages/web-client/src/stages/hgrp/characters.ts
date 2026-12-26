import type { StrikeViewOptions } from '@ecs/systems/debug/StrikeViewSystem';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ModelBoundsComponent } from '@ecs/components/rendering/ModelBoundsComponent';
import { RootFrameComponent } from '@ecs/components/rendering/RootFrameComponent';
import type { WorldSphere } from '@ecs/utils/worldBounds';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import { World } from '@ecs/core/ecs/World';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { GLTFModel } from '@renderer/assets/GltfModel';
import { HGRPCharacterFlags } from '@hgrp/render/material/descriptor';
import { sceneSettings } from '@renderer/webGPU/renderer/sceneSettings';
import { quat, vec3 } from 'gl-matrix';

import { retainCachedAssets } from '../../app/assetCache';
import { openBuildHGRPAssets } from '../../app/hgrpAssetSet';
import type { PackSourcePool } from '../../app/buildPackServices';
import { headSphere, rowSlots } from '../lineup';
import type { HGRPAssetSet } from '@hgrp/assets/assetSet';
import {
  hgrpBaseBodies,
  type HGRPClipSource,
  readHGRPCharacterSources,
} from '@hgrp/assets/sources';
import { type HGRPContent, openHGRPContent } from '@hgrp/content';
import { type HGRPCharacterPicture, readCharacterPicture } from '@hgrp/readers/characterVolume';
import {
  compareHGRPRelease,
  type HGRPCharacterIdentity,
  loadHGRPRoster,
} from '@hgrp/assets/roster';
import { hgrpPageRequest } from './sceneRequest';
import {
  playHGRPAnimatorEntrance,
  playHGRPClip,
  setHGRPPlaying,
  stopHGRPPlayback,
} from '@hgrp/prefabs/animator';
import { HGRPCharacter, setHGRPMaxPotential as setMaxPotential } from '@hgrp/prefabs/character';
import { loadHGRPCharacter, unloadHGRPCharacter } from '@hgrp/prefabs/lifecycle';
import { equipHGRPWeapon } from '@hgrp/prefabs/weapon';
import { drawHGRPOutfit } from './bodyParts';
import { hgrpLightRig } from './lightPage';
import { applyHGRPPartsCloth } from './partsCloth';
import { setHGRPWeatherSource } from './weather';
import { gameText, type Text, untranslated } from '../../ui/i18n/text';

// The HGRP stage roster: which characters exist, which of them are on stage, and where they
// stand. A character's assets are only fetched when it is first switched on, because one
// character costs 200-350 MB of decoded texture data that is held for the session — loading
// the whole roster up front exhausts the tab long before the picture is interesting.
//
// Layout runs in LAYOUT space — metres at the assets' own scale, ground at y = 0 — and turns
// each character's row slot plus the user's adjustments into the entity's transform:
//
//   world scale     = globalScale x character scale
//   anchor          = the model-space point set on the slot's ground point (bounds centre x/z,
//                     the model origin's y — the height its clips pose the feet from)
//   slot ground pt  = globalScale x (slot + offset), lifted to the stage ground
//   position        = slot ground point - R(rotation) * (world scale * anchor)
//
// Subtracting the ROTATED, SCALED anchor keeps the feet on the slot point when the character
// is rotated or resized: the transform rotates about the model origin, which is not where
// the feet are. Global scale scales the layout too (slots spread apart with the characters)
// so the group keeps its arrangement; the ground plane (main.ts) does not move.
//
// The shaders read the draw's world scale off the model matrix (core/hgrp_transform.wgsl), so
// no shading constant needs retuning when these change.

// Folders the data gives one name (the player character's builds and outfits): what tells
// them apart, after the name
const FOLDER_QUALIFIERS: Readonly<Record<string, Text>> = {
  endminf: { en: 'female', zh: '女' },
  endminfink: { en: 'female, ink', zh: '女·水墨' },
  endminm: { en: 'male', zh: '男' },
  endminmink: { en: 'male, ink', zh: '男·水墨' },
};

/** What the UI calls a character: its name where the data has one, else its folder. */
export function hgrpCharacterName(character: HGRPStageCharacter): Text {
  if (!character.identity) return untranslated(character.label);
  const name = gameText(character.identity.name);
  const qualifier = FOLDER_QUALIFIERS[character.label];
  if (!qualifier) return name;
  return { en: `${name.en} (${qualifier.en})`, zh: `${name.zh}（${qualifier.zh}）` };
}

/** A character of the roster as the stage shows it: where it stands, and whether it does. */
export class HGRPStageCharacter extends HGRPCharacter {
  // What the data calls it and its head card (roster.ts); undefined for a folder the data does not
  // name
  identity: HGRPCharacterIdentity | undefined = undefined;
  // A base body of the wardrobe standing on its own: loaded by name, not offered in the roster
  baseBody = false;
  visible = false;
  // Layout-space ground point of the slot (y is always 0), assigned by the row layout
  slot: readonly [number, number, number] = [0, 0, 0];
  // Calibration-panel adjustments, in layout metres / degrees / a multiplier on globalScale
  offset = { x: 0, y: 0, z: 0 };
  rotation = { x: 0, y: 0, z: 0 };
  scale = 1;

  // Footprint along X, what the row layout spaces the characters by
  get width(): number {
    return this.bounds ? this.bounds.max[0] - this.bounds.min[0] : 0;
  }
}

export const hgrpStage = {
  // Uniform scale of the whole layout; 1 = the assets' metre scale. Larger values make the
  // characters fill the camera's orbit range, which is what the detail-inspection sessions
  // need. `?scale=` seeds it, the Stage tab edits it live.
  globalScale: 4,
  // Ground plane height (main.ts createPlane); the characters' feet sit here.
  groundY: -1,
  characters: [] as HGRPStageCharacter[],
  // How the user has clips move cloth, which a character of the roster starts with; undefined, as
  // each clip has it
  clipCloth: {} as { own?: boolean; borrowed?: boolean },
  // Whether effects are loaded and drawn (setHGRPEffects)
  effects: true,
  // The published asset set the roster was read from, and what its characters share
  content: undefined as HGRPContent | undefined,
  // How the set's character screen finishes its picture; undefined when the set has none
  characterPicture: undefined as HGRPCharacterPicture | undefined,
  // What the strike view shows when it is switched on (strikeView.ts)
  strikeView: { hidden: new Set(), fade: 3 } as StrikeViewOptions,
};

export function hgrpContent(): HGRPContent {
  if (!hgrpStage.content) throw new Error('[hgrp] the asset set is not open yet');
  return hgrpStage.content;
}

// Clear space between two models' bind-pose bounding boxes, in layout metres.
const CHARACTER_GAP = 0.5;

// Every character in the asset manifest is a roster entry, so a newly converted character
// (hgrp-cook convert) appears in the Stage tab without a code change. Only locations are
// listed — the preset JSON is read at load time, so an unswitched character costs nothing
// but its row in the list.
async function openStageAssets(workers: PackSourcePool): Promise<HGRPAssetSet> {
  const assets = await openBuildHGRPAssets(workers);
  void retainCachedAssets(assets.urls());
  return assets;
}

function readRoster(assets: HGRPAssetSet): HGRPStageCharacter[] {
  return readHGRPCharacterSources(assets).map(
    ({ folder, source }) =>
      new HGRPStageCharacter({
        assetId: `hgrp_${folder}`,
        label: folder,
        source,
        maxPotential: characterFlags().maxPotential ?? false,
      }),
  );
}

/**
 * Sets the layout's uniform scale. It is the world's units per metre, which the renderer's effect
 * shaders measure the authored metre lengths in, so the two change together.
 */
export function setHGRPStageScale(scale: number): void {
  hgrpStage.globalScale = scale;
  sceneSettings.worldUnitsPerMetre = scale;
}

export async function resetHGRPStage(workers: PackSourcePool): Promise<void> {
  setHGRPStageScale(hgrpScaleFromUrl());
  const assets = await openStageAssets(workers);
  const content = await openHGRPContent(assets);
  content.effects.enabled = hgrpStage.effects;
  hgrpStage.content = content;
  const volume = await content.characterVolume();
  hgrpStage.characterPicture = volume && readCharacterPicture(volume);
  const identities = await loadHGRPRoster(assets);
  const byRelease = compareHGRPRelease(identities);
  const characters = readRoster(assets).sort((a, b) => byRelease(a.label, b.label));
  const baseBodies = new Set(hgrpBaseBodies(assets));
  for (const character of characters) {
    character.identity = identities.get(character.label);
    character.baseBody = baseBodies.has(character.label);
    character.ownClipCloth = hgrpStage.clipCloth.own;
    character.borrowedClipCloth = hgrpStage.clipCloth.borrowed;
  }
  hgrpStage.characters = characters;
  setHGRPWeatherSource(assets);
  emitStageChange();
}

export function hgrpScaleFromUrl(): number {
  const scale = hgrpPageRequest().scale;
  return scale !== undefined && scale > 0 ? scale : hgrpStage.globalScale;
}

// `?refined=1` mounts every weapon in its max-refinement variant, like `?maxpotential=1`; the
// character panel switches it per character.
function refinedFromUrl(): boolean {
  return hgrpPageRequest().refined ?? false;
}

// Optional material layers are per character, so the switch travels with the load call.
// `?maxpotential=1` turns on every character's CharacterNPR_VFX layer for look comparison,
// the same way `?clip=` picks an animation.
function characterFlags(): HGRPCharacterFlags {
  return {
    maxPotential: hgrpPageRequest().maxPotential ?? false,
  };
}

// The panels rebuild their per-character sections from this, since a character can join the
// stage at any time.
const listeners = new Set<() => void>();

export function onHGRPStageChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emitStageChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * A world-space sphere around the character's head, posed as it is this frame: the head
 * joint's position, with a radius taken as a share of the character's height. Undefined until
 * the first animation tick has composed the pose.
 */
export function hgrpCharacterHeadSphere(character: HGRPStageCharacter): WorldSphere | undefined {
  const entity = character.entity;
  const bounds = entity?.tryGetComponent(ModelBoundsComponent);
  const model = assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
  const node = model?.nodes?.findIndex((candidate) => candidate.name === character.headJoint) ?? -1;
  return entity && bounds && headSphere(entity, node, bounds);
}

/**
 * Unlocks or locks the character's max potential: its CharacterNPR_VFX layer
 * (HGRPCharacterFlags.maxPotential) and its potential effects.
 */
export async function setHGRPMaxPotential(
  world: World,
  character: HGRPStageCharacter,
  on: boolean,
): Promise<void> {
  await setMaxPotential(world, hgrpContent(), character, on);
  emitStageChange();
}

/**
 * Mount `weaponId` (a library weapon of the slot's type) in every socket of the character's
 * weapon slot, replacing what was there.
 */
export async function setHGRPWeapon(
  world: World,
  character: HGRPStageCharacter,
  weaponId: string,
): Promise<void> {
  await equipHGRPWeapon(world, hgrpContent(), character, weaponId, characterFlags());
  emitStageChange();
}

/** Show the mounted weapon in its max-refinement variant, or back in its base one. */
export async function setHGRPWeaponRefined(
  world: World,
  character: HGRPStageCharacter,
  refined: boolean,
): Promise<void> {
  const slot = character.weapon;
  if (!slot) throw new Error(`[hgrp] ${character.label} has no weapon slot`);
  slot.refined = refined;
  if (slot.id) await setHGRPWeapon(world, character, slot.id);
  else emitStageChange();
}

// Progress changes per received chunk, so it has its own channel: a stage-change listener
// rebuilds whole panels and must not run at download rate
const progressListeners = new Set<() => void>();

export function notifyLoadProgress(): void {
  for (const listener of progressListeners) listener();
}

export function onHGRPLoadProgress(listener: () => void): () => void {
  progressListeners.add(listener);
  return () => {
    progressListeners.delete(listener);
  };
}

/**
 * A clip of the character's pool by request: a number is the n-th own clip, a name is matched
 * against the pool names and then the bare clip names, own clips first — so another
 * character's clip can be asked for by the name it has in its own folder.
 */
export function hgrpClipFor(
  character: HGRPStageCharacter,
  clip: number | string,
): HGRPClipSource | undefined {
  const { clips } = character.source;
  if (typeof clip === 'number') return clips.filter((entry) => entry.own)[clip];
  return (
    clips.find((entry) => entry.name === clip) ??
    clips.find((entry) => entry.name.slice(entry.name.lastIndexOf('/') + 1) === clip)
  );
}

// The clip a character takes the stage with when one is requested (`?clip=`): it loops, for look
// comparison against reference footage, instead of the Character Info entrance
function requestedClipOf(character: HGRPStageCharacter): HGRPClipSource | undefined {
  const { clip } = hgrpPageRequest();
  return clip === undefined ? undefined : hgrpClipFor(character, clip);
}

// Every time a character comes on stage it plays its Character Info entrance, which runs on into
// the overview idle through the Animator's exit-time transitions; a requested clip loops instead,
// and a character without either holds its bind pose
function playHGRPEntrance(character: HGRPStageCharacter): void {
  const requested = requestedClipOf(character);
  if (requested) {
    playHGRPClip(character, requested.name, { loop: true });
    setHGRPPlaying(character, true);
  } else if (!playHGRPAnimatorEntrance(character)) {
    stopHGRPPlayback(character);
  }
}

/** Loads the character as the stage draws it, hidden, at its place. */
export async function loadHGRPStageCharacter(
  world: World,
  character: HGRPStageCharacter,
): Promise<void> {
  await loadHGRPCharacter(world, hgrpContent(), character, {
    flags: characterFlags(),
    refined: refinedFromUrl(),
    lightScreen: hgrpLightRig.page,
    weaveCloth: hgrpPageRequest().weave ?? true,
    clip: requestedClipOf(character)?.name,
    onProgress: notifyLoadProgress,
  });
  const { wardrobe } = character;
  if (wardrobe?.self) {
    await drawHGRPOutfit(
      hgrpContent(),
      wardrobe,
      wardrobe.outfit,
      () => character.wardrobe === wardrobe,
    );
  }
  applyHGRPPartsCloth(character);
  homeHGRPCharacter(world, character);
}

/**
 * Stands the character at its place on the stage (applyHGRPPlacement), carried from there by
 * the clips it plays: a motion that travels over its own stage dances away from the spot and back.
 */
export function homeHGRPCharacter(world: World, character: HGRPStageCharacter): void {
  const entity = character.entity;
  if (!entity) return;
  if (!entity.tryGetComponent(RootFrameComponent)) {
    entity.addComponent(world.createComponent(RootFrameComponent, {}));
  }
  applyHGRPPlacement(character);
}

// The entity exists from early in the load on (the rest of the load hangs its clips, effects
// and weapon on it), so it does not tell whether the load is done
export function isHGRPCharacterLoading(character: HGRPStageCharacter): boolean {
  return character.loading !== undefined;
}

/** Whether the character stands on stage: switched on, and its load finished. */
export function hgrpOnStage(character: HGRPStageCharacter): boolean {
  return character.visible && character.entity !== undefined && !character.loading;
}

export async function setHGRPCharacterVisible(
  world: World,
  character: HGRPStageCharacter,
  visible: boolean,
): Promise<void> {
  character.visible = visible;
  if (visible && !character.entity) {
    const load = loadHGRPStageCharacter(world, character);
    // Listeners see the in-flight load (isHGRPCharacterLoading) before its result
    emitStageChange();
    try {
      await load;
    } catch (error) {
      character.visible = false;
      emitStageChange();
      throw error;
    }
  } else if (!visible && character.loading) {
    // A load is not cut short: what it builds goes once it is done
    await character.loading.catch(() => undefined);
  }
  // The character may have been switched on or off again while it loaded. Switched off, it is
  // unloaded; hiding it while keeping it loaded is the inspector's render switch.
  if (character.visible) {
    const render = character.entity?.tryGetComponent(MeshRenderComponent);
    if (render) render.visible = true;
    playHGRPEntrance(character);
  } else if (character.entity) {
    unloadHGRPCharacter(world, character);
  }
  relayoutHGRPStage();
  emitStageChange();
}

// The row re-packs around whoever is on stage, so switching a character off closes its gap
// instead of leaving a hole in the arrangement.
export function relayoutHGRPStage(): void {
  const onStage = hgrpStage.characters.filter(hgrpOnStage);
  const slots = rowSlots(
    onStage.map((character) => character.width),
    CHARACTER_GAP,
  );
  onStage.forEach((character, i) => (character.slot = [slots[i], 0, 0]));
  applyAllHGRPPlacements();
}

const scratchAnchor = vec3.create();
const scratchQuat = quat.create();

export function applyHGRPPlacement(character: HGRPStageCharacter): void {
  const transform = character.entity?.getComponent<Transform3DComponent>(
    Transform3DComponent.componentName,
  );
  if (!transform) {
    return;
  }
  const { globalScale, groundY } = hgrpStage;
  const worldScale = globalScale * character.scale;
  const { offset, rotation, slot, anchor } = character;

  // Same quaternion construction as Transform3DComponent.getWorldMatrix (degrees in).
  quat.fromEuler(scratchQuat, rotation.x, rotation.y, rotation.z);
  vec3.set(scratchAnchor, anchor[0] * worldScale, anchor[1] * worldScale, anchor[2] * worldScale);
  vec3.transformQuat(scratchAnchor, scratchAnchor, scratchQuat);

  transform.setPosition([
    globalScale * (slot[0] + offset.x) - scratchAnchor[0],
    groundY + globalScale * offset.y - scratchAnchor[1],
    globalScale * (slot[2] + offset.z) - scratchAnchor[2],
  ]);
  transform.setRotation([
    (rotation.x * Math.PI) / 180,
    (rotation.y * Math.PI) / 180,
    (rotation.z * Math.PI) / 180,
  ]);
  transform.setScale([worldScale, worldScale, worldScale]);

  const home = character.entity?.tryGetComponent(RootFrameComponent)?.home;
  if (home) {
    vec3.set(home.position, transform.position[0], transform.position[1], transform.position[2]);
    quat.copy(home.rotation, scratchQuat);
    vec3.set(home.scale, worldScale, worldScale, worldScale);
  }
}

export function applyAllHGRPPlacements(): void {
  for (const character of hgrpStage.characters) {
    applyHGRPPlacement(character);
  }
}

export function resetHGRPPlacement(character: HGRPStageCharacter): void {
  character.offset.x = 0;
  character.offset.y = 0;
  character.offset.z = 0;
  character.rotation.x = 0;
  character.rotation.y = 0;
  character.rotation.z = 0;
  character.scale = 1;
  applyHGRPPlacement(character);
}
