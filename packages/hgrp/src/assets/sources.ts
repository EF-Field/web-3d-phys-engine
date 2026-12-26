// What the asset set holds for each character folder and for the weapon library, as byte
// sources and paths: read once from the manifest, so a character costs nothing until it is
// loaded.
import type { HGRPWeaponIndex } from '../formats/weapons';
import { type ByteSource, readJson } from '@renderer/assets/download';
import type { HGRPAssetSet } from './assetSet';
import type { HGRPClipBrowse, HGRPClipIndexRow, HGRPClipTag, HGRPClipUse } from '../formats/clips';
import { hgrpClipFolderOf } from './manifest';

// One clip file of the pool (assets/hgrp/<folder>/clips/<clip>.glb) as one character sees it:
// `own` for the clips in its own folder, listed first under their bare name; the body-type
// sets (`_common/<bodyType>/<clip>`) and every other character's clips (`<folder>/<clip>`)
// follow, so a rig can be driven by any clip on the stage (matched by node path — the shared
// Bip001 chain moves, the rest holds its pose). The pool is a catalogue: a clip's file is
// fetched and joined onto the model the first time it is asked for, never up front — with a
// thousand clips in the set, eager loading would cost each character gigabytes.
export interface HGRPClipSource {
  name: string;
  source: ByteSource;
  own: boolean;
  // The clip folder it comes from (`pelica`, `_common/boy`)
  folder: string;
  // From the folder's clips/index.json (formats/clips.ts): seconds, and whether the clip keys
  // the body's root joint. An overlay that only moves cloth or hair is still in the pool, but
  // never the clip a character starts with.
  duration: number;
  drivesBody: boolean;
  // The body is solved from muscle curves against the playing character's Avatar; on a
  // character without one only the secondary bones move
  humanoid: boolean;
  use?: HGRPClipUse;
  tags: readonly HGRPClipTag[];
  browse: HGRPClipBrowse;
}

export interface HGRPCharacterSource {
  model: ByteSource;
  preset: ByteSource;
  // By file name
  textures: Record<string, ByteSource>;
  clips: readonly HGRPClipSource[];
  // The character's Unity Avatar and the converter's binding of it to the glb, for the
  // characters that have humanoid clips (hgrp-cook convert)
  avatar?: ByteSource;
  avatarBinding?: ByteSource;
  // The face rig, resting emotion and blink (facial.json), for the characters with a face rig
  facial?: ByteSource;
  // The bone cloth chains and their colliders (cloth.json), for the characters that have them
  cloth?: ByteSource;
  // The Character Info light rig (prefabs/lightRig.ts); three characters have no Character Info
  // prefab in the asset set and therefore no rig
  lighting?: ByteSource;
  // The converter's binding of the rig's follower anchors to the glb
  lightingBinding?: ByteSource;
  // Where the weapons and props the character mounts sit in its glb (hgrp-cook attachments)
  attachments?: ByteSource;
  // The effects its clips fire, placed on the glb's nodes (hgrp-cook vfx)
  vfxPath?: string;
  // Its Animator states and what its props play in each (prefabs/animator.ts)
  animator?: ByteSource;
  // Its world side: skills and their timelines, where their effects mount, body type, movement
  // data (formats/battle.ts); the characters the export gives a world template
  battlePath?: string;
  // What it sounds like (formats/sounds.ts), its files in `audio/` beside
  soundsPath?: string;
  // The character as a body a wardrobe is worn on (formats/wardrobe.ts), where a wardrobe fits it
  wardrobePath?: string;
  // The props' own clips, by attached animation name (`props/<mount>/<clip>`)
  propClips: Record<string, ByteSource>;
  // Its world weapons (prefabs/worldWeapons.ts), by path in the folder (`world/index.json`, ...)
  worldFiles: Record<string, ByteSource>;
  // Its combat modes' models (prefabs/modeModels.ts), by path in the folder
  // (`modes/<key>/<key>.glb`, `modes/<key>/preset.json`)
  modeFiles: Record<string, ByteSource>;
}

// A weapon of the library (assets/hgrp/_weapons/), shared by every character that mounts it:
// one asset per model, one entity per socket it fills
export interface HGRPWeaponSource {
  id: string;
  // The data's weapon type (`sword`, `funnel`, ...): weapons of one type fit the same sockets
  type: string;
  rarity: number;
  name: { en: string; cn: string };
  model: string;
  // The characters it is the signature weapon of
  signatureOf: readonly string[];
  modelFile: ByteSource;
  preset: ByteSource;
  // The max-refinement variant (精炼满级), for the weapons that have one
  refined: ByteSource | undefined;
  // The effects the model carries (prefabs/weaponEffects.ts), for the weapons that have any; a
  // path in the asset set
  effectsPath: string | undefined;
  // By file name
  textures: Record<string, ByteSource>;
}

export function hgrpWeaponAssetId(weapon: HGRPWeaponSource, refined = false): string {
  return `hgrp_weapon_${weapon.model}${refined ? '_refined' : ''}`;
}

function folderOf(path: string): string {
  return path.split('/')[0];
}

// The files of a kind grouped by character folder, each keyed by `name` of its path
function byFolder(
  files: ReadonlyMap<string, ByteSource>,
  name: (path: string, folder: string) => string,
): Map<string, Record<string, ByteSource>> {
  const grouped = new Map<string, Record<string, ByteSource>>();
  for (const [path, source] of files) {
    const folder = folderOf(path);
    const sources = grouped.get(folder) ?? {};
    sources[name(path, folder)] = source;
    grouped.set(folder, sources);
  }
  return grouped;
}

/**
 * Every character folder of the set, in manifest order, with its files. A folder with a model
 * but no preset is left out.
 */
export function readHGRPCharacterSources(
  assets: HGRPAssetSet,
): { folder: string; source: HGRPCharacterSource }[] {
  const fileIn = (folder: string, name: string) => assets.file(`${folder}/${name}`);
  const pathIn = (folder: string, name: string) =>
    assets.file(`${folder}/${name}`) ? `${folder}/${name}` : undefined;

  const worldFilesByFolder = byFolder(assets.filesOf('worldWeapon'), (path, folder) =>
    path.slice(folder.length + 1),
  );
  const modeFilesByFolder = byFolder(assets.filesOf('modeModel'), (path, folder) =>
    path.slice(folder.length + 1),
  );
  const propClipsByFolder = byFolder(assets.filesOf('propClip'), (path, folder) =>
    path.slice(`${folder}/clips/`.length).replace(/\.glb$/, ''),
  );
  const texturesByFolder = byFolder(assets.filesOf('texture'), (path) => path.split('/').pop()!);

  // Clips live beside the model they were baked against, one glTF file per clip
  // (hgrp-cook convert, from the export's clip FBX files), and are joined onto a model
  // by node path when first selected — the model glb is never rewritten for a clip. Every clip
  // in the set is one pool: a character lists its own first, then the shared body-type sets,
  // then everyone else's.
  const clipInfo = new Map<string, HGRPClipIndexRow>();
  for (const [folder, index] of Object.entries(assets.manifest.clipIndexes)) {
    for (const clip of index.clips) clipInfo.set(`${folder}/${clip.name}`, clip);
  }
  const clipPool = [...assets.filesOf('clip')]
    .flatMap(([path, source]) => {
      const folder = hgrpClipFolderOf(path);
      const clip = path
        .split('/')
        .pop()!
        .replace(/\.glb$/, '');
      const info = clipInfo.get(`${folder}/${clip}`);
      if (!info) {
        console.warn(`[hgrp] ${path} is not in its folder's clip index, skipped`);
        return [];
      }
      return [
        {
          folder,
          clip,
          source,
          duration: info.duration,
          drivesBody: info.drivesBody,
          humanoid: info.humanoid ?? false,
          use: info.use,
          tags: info.tags ?? [],
          browse: info.browse,
        },
      ];
    })
    .sort((a, b) => a.folder.localeCompare(b.folder) || a.clip.localeCompare(b.clip));
  const shared = (entry: { folder: string }) => (entry.folder.startsWith('_') ? 0 : 1);
  const clipsFor = (folder: string): HGRPClipSource[] => [
    ...clipPool
      .filter((entry) => entry.folder === folder)
      .map((entry) => ({ ...entry, name: entry.clip, own: true })),
    ...clipPool
      .filter((entry) => entry.folder !== folder)
      .sort((a, b) => shared(a) - shared(b))
      .map((entry) => ({ ...entry, name: `${entry.folder}/${entry.clip}`, own: false })),
  ];

  return [...assets.filesOf('model')].flatMap(([path, model]) => {
    const folder = folderOf(path);
    const preset = fileIn(folder, 'preset.json');
    if (!preset) {
      console.warn(`[hgrp] ${folder} has no preset.json, skipped`);
      return [];
    }
    const source: HGRPCharacterSource = {
      model,
      preset,
      textures: texturesByFolder.get(folder) ?? {},
      clips: clipsFor(folder),
      avatar: fileIn(folder, 'avatar.json'),
      avatarBinding: fileIn(folder, 'avatar.binding.json'),
      facial: fileIn(folder, 'facial.json'),
      cloth: fileIn(folder, 'cloth.json'),
      lighting: fileIn(folder, 'lighting.json'),
      lightingBinding: fileIn(folder, 'lighting.binding.json'),
      attachments: fileIn(folder, 'attachments.json'),
      vfxPath: pathIn(folder, 'vfx.json'),
      animator: fileIn(folder, 'animator.json'),
      battlePath: pathIn(folder, 'battle.json'),
      soundsPath: pathIn(folder, 'sounds.json'),
      wardrobePath: pathIn(folder, 'wardrobe.json'),
      propClips: propClipsByFolder.get(folder) ?? {},
      worldFiles: worldFilesByFolder.get(folder) ?? {},
      modeFiles: modeFilesByFolder.get(folder) ?? {},
    };
    return [{ folder, source }];
  });
}

const BASE_BODY_PRESET = /^_wardrobe\/_bodies\/([^/]+)\/preset\.json$/;

/**
 * The base bodies characters wear the wardrobe on. Each has a character folder too, to stand on its
 * own, but is nobody of the roster.
 */
export function hgrpBaseBodies(assets: HGRPAssetSet): string[] {
  return [...assets.filesOf('wardrobeModel').keys()].flatMap(
    (path) => BASE_BODY_PRESET.exec(path)?.[1] ?? [],
  );
}

/** The weapon library: every weapon of _weapons/index.json, with the files of its model. */
export async function readHGRPWeaponLibrary(assets: HGRPAssetSet): Promise<HGRPWeaponSource[]> {
  const texturePaths = [...assets.filesOf('weaponTexture').keys()];
  // The shared textures as one model's reader reads them, the same for every weapon of the model
  const texturesOf = new Map<string, Record<string, ByteSource>>();
  const texturesFor = (model: string) => {
    let textures = texturesOf.get(model);
    if (!textures) {
      textures = {};
      for (const path of texturePaths) {
        textures[path.split('/').pop()!] = assets.file(path, `_weapons/${model}`)!;
      }
      texturesOf.set(model, textures);
    }
    return textures;
  };
  const indexFile = assets.file('_weapons/index.json');
  if (!indexFile) return [];
  const index = await readJson<HGRPWeaponIndex>(indexFile);
  return Object.entries(index.weapons).flatMap(([id, weapon]) => {
    const model = assets.file(`_weapons/${weapon.model}/${weapon.model}.glb`);
    const preset = assets.file(`_weapons/${weapon.model}/preset.json`);
    if (!model || !preset) {
      console.warn(`[hgrp] weapon ${id}: model ${weapon.model} is not in the asset manifest`);
      return [];
    }
    const refined = assets.file(`_weapons/${weapon.model}/refined.json`);
    const effects = `_weapons/${weapon.model}/effects.json`;
    const effectsPath = assets.file(effects) ? effects : undefined;
    return [
      {
        id,
        ...weapon,
        model: weapon.model,
        modelFile: model,
        preset,
        refined,
        effectsPath,
        textures: texturesFor(weapon.model),
      },
    ];
  });
}
