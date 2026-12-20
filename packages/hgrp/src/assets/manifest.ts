// The HGRP asset set is published apart from the app bundle and discovered at runtime from a
// manifest, so an unchanged file keeps its URL (and every cache of it) across app builds.
// Producers: the dev server plugin (web-client/hgrpAssets.ts) and the deploy tooling. This
// module is imported by both the browser and Node, so it must stay free of DOM and Vite APIs.

import type { HGRPClipIndex } from '../formats/clips';

export type { HGRPClipIndex };

/**
 * Where a file of the set is served: its own URL, resolved against the manifest's, or a member
 * of a pack (assets/pack.ts) — the pack's index in `packs`, the member's byte range in the pack's
 * unsealed payload, and the file's content id, the same for every copy of the file in any pack.
 * `copies` are the other packs holding it, each followed by its offset there: a file several
 * readers share is in the packs of each (HGRPAssetManifest.readers).
 */
export type HGRPFileLocation =
  | string
  | readonly [pack: number, offset: number, length: number, id: string, copies?: readonly number[]];

export interface HGRPAssetManifest {
  // Asset path under the hgrp root (`laevat/textures/T_x.png`) -> where it is served
  files: Record<string, HGRPFileLocation>;
  // The packs members are read from, as URLs resolved against the manifest's
  packs?: readonly string[];
  // What fetching each takes: each of `packs`, or for a set of loose files each of `files`, in their
  // order
  bytes?: readonly number[];
  // Who reads the shared libraries (a character folder, `_weapons/<model>`, `_cutscenes/<id>`) ->
  // the packs holding its own copies of their files, as indices into `packs`
  readers?: Readonly<Record<string, readonly number[]>>;
  // Clip folder (`pelica`, `_common/boy`) -> its index, inlined because the roster needs every
  // clip's duration before any clip is fetched
  clipIndexes: Record<string, HGRPClipIndex>;
}

// Every file the stage consumes, by kind; anything else under the hgrp root is not published.
// A character folder holds `<folder>.glb`, with the props it always carries grafted in
// (`attachments.json` says where, and where its weapon mounts); the weapons, which any
// character of their type can hold, live in the library `_weapons/` (`index.json`, one
// `<model>/` folder per weapon model, their textures shared in `textures/`); shared
// body-type clip sets live under `_common/<bodyType>/clips/`.
// A character folder; `_`-prefixed folders are shared (`_common`, `_weapons`, `_global`), so a
// character kind must not claim their files.
const CHARACTER = String.raw`[^_/][^/]*`;
const inCharacter = (rest: string) => new RegExp(`^${CHARACTER}/${rest}$`);

export const HGRP_ASSET_KINDS = {
  model: inCharacter(String.raw`[^/]+\.glb`),
  preset: inCharacter(String.raw`preset\.json`),
  // A texture as PNG, or as KTX2 where the cook compressed it (hgrp-cook texture-compress)
  texture: inCharacter(String.raw`textures/[^/]+\.(?:png|ktx2)`),
  avatar: inCharacter(String.raw`avatar\.json`),
  avatarBinding: inCharacter(String.raw`avatar\.binding\.json`),
  facial: inCharacter(String.raw`facial\.json`),
  cloth: inCharacter(String.raw`cloth\.json`),
  lighting: inCharacter(String.raw`lighting\.json`),
  lightingBinding: inCharacter(String.raw`lighting\.binding\.json`),
  attachments: inCharacter(String.raw`attachments\.json`),
  // The character's Animator states (hgrp-cook convert) and its props' own clips
  animator: inCharacter(String.raw`animator\.json`),
  propClip: inCharacter(String.raw`clips/props/[^/]+/[^/]+\.glb`),
  // The world model's own weapons (hgrp-cook convert convertWorldWeapons, worldWeapons.ts):
  // their index, and per weapon its model, preset and clips
  worldWeapon: inCharacter(
    String.raw`world/(?:index\.json|[^/]+/(?:[^/]+\.glb|preset\.json|clips/[^/]+\.glb))`,
  ),
  // The models its combat modes draw it with (hgrp-cook convert convertModeModels,
  // prefabs/modeModels.ts): per model its glb and preset; the textures are the character's
  modeModel: inCharacter(String.raw`modes/[^/]+/(?:[^/]+\.glb|preset\.json)`),
  clip: new RegExp(String.raw`^(?:_common/[^/]+|${CHARACTER})/clips/[^/]+\.glb$`),
  weaponIndex: /^_weapons\/index\.json$/,
  weaponModel: /^_weapons\/[^/]+\/[^/]+\.glb$/,
  weaponPreset: /^_weapons\/[^/]+\/preset\.json$/,
  // A weapon's max-refinement variant: edits of its model (hgrp-cook convert)
  weaponRefined: /^_weapons\/[^/]+\/refined\.json$/,
  // The effects a weapon model carries, base and refined, placed on its nodes
  // (hgrp-cook vfx-weapons); the effects themselves are the library's
  weaponEffects: /^_weapons\/[^/]+\/effects\.json$/,
  weaponTexture: /^_weapons\/textures\/[^/]+\.(?:png|ktx2)$/,
  // The models skill-spawned entities show (hgrp-cook convert convertEntityLibrary,
  // formats/entities.ts): the index, per model its glb, preset and clips, the textures shared
  entityIndex: /^_entities\/index\.json$/,
  entityModel:
    /^_entities\/(?!textures\/)[^/]+\/(?:[^/]+\.glb|preset\.json|avatar(?:\.binding)?\.json|clips\/[^/]+\.glb)$/,
  entityTexture: /^_entities\/textures\/[^/]+\.(?:png|ktx2)$/,
  // The enemies (hgrp-cook convert convertEnemyLibrary, formats/enemies.ts), laid out likewise
  enemyIndex: /^_enemies\/index\.json$/,
  enemyModel:
    /^_enemies\/(?!textures\/)[^/]+\/(?:[^/]+\.glb|preset\.json|avatar(?:\.binding)?\.json|clips\/[^/]+\.glb)$/,
  enemyTexture: /^_enemies\/textures\/[^/]+\.(?:png|ktx2)$/,
  // The people nobody plays (hgrp-cook convert convertNpcLibrary, formats/npcs.ts): the index, per
  // person the model and preset, the textures shared
  npcIndex: /^_npcs\/index\.json$/,
  npcModel: /^_npcs\/(?!textures\/)[^/]+\/(?:[^/]+\.glb|preset\.json)$/,
  npcTexture: /^_npcs\/textures\/[^/]+\.(?:png|ktx2)$/,
  // The effect library (hgrp-cook vfx): the effects with their materials, published in
  // packs by the folders naming them (hgrp-cook vfx-packs), and the meshes and textures
  // they share; a character's triggers name its effects
  vfxPackIndex: /^_vfx\/packs\/index\.json$/,
  vfxPack: /^_vfx\/packs\/(?!index\.json$)[^/]+\.json$/,
  vfxMesh: /^_vfx\/meshes\/[^/]+\.glb$/,
  vfxTexture: /^_vfx\/textures\/[^/]+\.(?:png|ktx2)$/,
  // An effect's vertex animation textures as their texels (formats/preset.ts rawTextures)
  vfxVat: /^_vfx\/vat\/[^/]+\.bin$/,
  vfxTriggers: inCharacter(String.raw`vfx\.json`),
  // The world side of a character (hgrp-cook battle, formats/battle.ts): skills and their
  // timelines, montages, mount points, body type, movement data
  battle: inCharacter(String.raw`battle\.json`),
  // What it sounds like (hgrp-cook battle, formats/sounds.ts) and the files of it
  sounds: inCharacter(String.raw`sounds\.json`),
  sound: new RegExp(String.raw`^(?:_common|${CHARACTER})/audio/[^/]+\.ogg$`),
  // The camera clips its skills take over the view with (hgrp-cook skill-cameras,
  // readers/skillCamera.ts), named by `HGRPBattle.cameras`
  skillCamera: inCharacter(String.raw`cameras/[^/]+\.json`),
  // The gameplay settings every character shares: MovementSettings, the squad's formation and
  // follow / AI settings (verbatim from the export)
  gameplaySettings: /^_global\/(?:movement|formation|aiFollow|aiGlobal)\.json$/,
  // The character weather data (hgrp-cook weather, weatherData.ts): the wetness curves,
  // the rain textures' tiling and the textures themselves
  weather: /^_global\/weather\.json$/,
  weatherTexture: /^_global\/weather\/[^/]+\.png$/,
  // The emotion library every face rig shares (hgrp-cook emotions, formats/emotions.ts)
  emotionLibrary: /^_global\/emotions\.json$/,
  // The roster's names and head-card portraits (hgrp-cook roster, roster.ts)
  roster: /^_global\/roster\.json$/,
  rosterPortrait: /^_global\/roster\/[^/]+\.png$/,
  // The character screen's post-processing volume (hgrp-cook character-volume,
  // formats/characterVolume.ts) and the reflection cubemap it names
  characterVolume: /^_global\/charInfoVolume\.json$/,
  characterReflectionMap: /^_global\/charinfo\/reflection\.bin$/,
  // Entity render VFX (hgrp-cook vfx-entity): one effect per file, an additive one's
  // material beside it; their textures are the library's
  vfxEntity: /^_vfx\/entity\/[^/]+\.entity\.json$/,
  vfxEntityPreset: /^_vfx\/entity\/[^/]+\.preset\.json$/,
  // The factory (hgrp-cook factory, formats/factory.ts): the catalog, the units' geometry, their
  // textures, the item icon atlas, the building icons and the vertex animation textures
  factoryCatalog: /^_factory\/factory\.json$/,
  factoryUnit: /^_factory\/units\/[^/]+\.glb$/,
  factoryTexture: /^_factory\/textures\/[^/]+\.(?:png|ktx2)$/,
  factoryIcon: /^_factory\/icons\/(?:items\.png|buildings\/[^/]+\.png)$/,
  factoryVat: /^_factory\/vat\/[^/]+\.bin$/,
  // Static scenes (hgrp-cook scenes, formats/scene.ts): the scene list, each scene's tables and
  // instances, a room's reflection cubemap, and the geometry and textures every scene shares
  sceneIndex: /^_scenes\/index\.json$/,
  scene: /^_scenes\/[^/]+\/scene\.json$/,
  sceneInstances: /^_scenes\/[^/]+\/instances\.bin$/,
  sceneReflection: /^_scenes\/[^/]+\/reflection\.bin$/,
  sceneMesh: /^_scenes\/meshes\/[^/]+\.glb$/,
  sceneTexture: /^_scenes\/textures\/[^/]+\.(?:png|ktx2)$/,
  // Cutscenes (hgrp-cook cutscene, formats/cutscene.ts): the list, each cutscene's timeline, and
  // what only it plays: the clips, camera tracks, sounds and lights its timeline names, its suns and skies
  cutsceneIndex: /^_cutscenes\/index\.json$/,
  cutscene: /^_cutscenes\/[^/]+\/cutscene\.json$/,
  cutsceneClip: /^_cutscenes\/[^/]+\/clips\/[^/]+\.glb$/,
  cutsceneCamera: /^_cutscenes\/[^/]+\/cameras\/[^/]+\.json$/,
  cutsceneLights: /^_cutscenes\/[^/]+\/lights\.json$/,
  cutsceneSky: /^_cutscenes\/[^/]+\/sky\.json$/,
  cutsceneSkyMap: /^_cutscenes\/[^/]+\/sky_\d+\.bin$/,
  // The pieces of scenery that play in it, what they wear, and the textures all cutscenes' share
  cutsceneProp: /^_cutscenes\/[^/]+\/props\/[^/]+\.glb$/,
  cutscenePropPreset: /^_cutscenes\/[^/]+\/props\/[^/]+\.preset\.json$/,
  cutscenePieces: /^_cutscenes\/[^/]+\/props\.json$/,
  cutsceneTexture: /^_cutscenes\/textures\/[^/]+\.(?:png|ktx2)$/,
  cutsceneSound: /^_cutscenes\/[^/]+\/audio\/[^/]+\.ogg$/,
} as const;

export const HGRP_CLIP_INDEX = /^(?:_common\/)?[^/]+\/clips\/index\.json$/;

export type HGRPAssetKind = keyof typeof HGRP_ASSET_KINDS;

// The kinds are disjoint: a file of two kinds would be read by whichever is listed first
export function hgrpAssetKind(path: string): HGRPAssetKind | undefined {
  const kinds = (Object.keys(HGRP_ASSET_KINDS) as HGRPAssetKind[]).filter((kind) =>
    HGRP_ASSET_KINDS[kind].test(path),
  );
  if (kinds.length > 1) {
    throw new Error(`HGRP asset ${path} matches several kinds: ${kinds.join(', ')}`);
  }
  return kinds[0];
}

// The folder a clip belongs to: a character's (`pelica`) or a body-type set's (`_common/boy`)
export function hgrpClipFolderOf(path: string): string {
  return path.replace(/\/clips\/[^/]+$/, '');
}
