import { mat4 } from 'gl-matrix';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { setShown } from '@ecs/entities/cutscene';
import { createSocketedModel } from '@ecs/entities/socketedModel';
import { addEffectEntity } from '@ecs/systems/animation/effectEntity';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import type { AnimationClip } from '@animation/clip/types';
import type { EntityRenderVfxAsset } from '@renderer/assets/vfx/resources';
import { type CameraTrack, sampleCameraTrack } from '@animation/camera/track';
import { readCutscene } from '@animation/cutscene/read';
import type { CutsceneSources } from '@animation/cutscene/sources';
import type { Cutscene, CutsceneActor } from '@animation/cutscene/types';
import { type FacialEmotion, type FacialRig, type FacialSampler } from '@animation/facial/facial';
import { readJson } from '@renderer/assets/download';
import { ownedBuffer } from '@renderer/assets/worker/transfer';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { ClothComponent } from '@ecs/components/rendering/ClothComponent';
import { EntityRenderVfxComponent } from '@ecs/components/rendering/EntityRenderVfxComponent';
import { LightSource3DComponent } from '@ecs/components/rendering/LightSource3DComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPAssetSet } from '../assets/assetSet';
import { hgrpWeaponAssetId } from '../assets/sources';
import { listVfxEffects, type LoadedVfxEffect } from '../assets/vfxLibrary';
import type { HGRPContent } from '../content';
import {
  HGRP_CUTSCENE_INDEX,
  HGRP_CUTSCENE_INDEX_SCHEMA,
  HGRP_CUTSCENE_ROOT,
  hgrpCutsceneFile,
  type HGRPCutsceneIndex,
  type HGRPCutsceneRow,
} from '../formats/cutscene';
import {
  HGRP_CUTSCENE_PIECES,
  HGRP_CUTSCENE_PROP_PRESET,
  HGRP_CUTSCENE_PIECES_SCHEMA,
  type HGRPCutscenePieces,
} from '../formats/cutscenePieces';
import type { HGRPPreset } from '../formats/preset';
import type { HGRPSceneLight } from '../formats/scene';
import { readHGRPCameraTrack } from '../readers/cameraTrack';
import { hgrpFacialEmotion } from '../readers/emotion';
import { hgrpPerformedClip } from '../readers/performedClip';
import { applyHGRPClipCloth } from './animator';
import { ensureHGRPClip, type HGRPCharacter, hgrpClothOn } from './character';
import { type HGRPLibraryModel, loadHGRPLibraryModel } from './libraryModel';
import { loadHGRPModel } from './model';
import { loadHGRPWeapon } from './weapon';
import { addHGRPSceneLights, sceneMaterial } from './scene';

const COOK = 'hgrp-cook convert --cutscenes-only';
const EMOTION = 'emotion:';
const LIGHTS = 'lights.json';

// Who plays an actor, as what is attached to it needs it: the character it is, or the entity an
// enemy, an npc or a prop was loaded as for this cutscene alone
interface Performer {
  entity: Entity;
  assetId: string;
  character?: HGRPCharacter;
}

const modelOf = ({ assetId }: Performer) =>
  assetRegistry.getAssetDescriptor<'gltf'>(assetId)!.rawData as GLTFModel;

/** The cutscenes the set holds, of those it lists: a deployment keeps some back. */
export async function readHGRPCutscenes(assets: HGRPAssetSet): Promise<HGRPCutsceneRow[]> {
  if (!assets.file(HGRP_CUTSCENE_INDEX)) return [];
  const index = await assets.json<HGRPCutsceneIndex>(
    HGRP_CUTSCENE_INDEX,
    HGRP_CUTSCENE_INDEX_SCHEMA,
    COOK,
  );
  return index.cutscenes.filter(({ file }) => assets.file(`${HGRP_CUTSCENE_ROOT}/${file}`));
}

export interface HGRPCutsceneLoadOptions {
  // The character an actor's `asset` names, loaded as its stage loads one (loadHGRPCharacter);
  // undefined for one the stage does not have
  character(asset: string): Promise<HGRPCharacter | undefined>;
  // Hears how many of its actors and shots are ready, of how many
  onProgress?: (done: number, total: number) => void;
}

/** A cutscene with all it plays loaded: what `playCutscene` takes. */
export interface HGRPCutscene {
  cutscene: Cutscene;
  sources: CutsceneSources;
  // The entity of each actor, by the actor's id
  cast: ReadonlyMap<string, Entity>;
  // The entity of each of its own lights, by the light's source: off, in the cutscene's frame
  lights: ReadonlyMap<string, Entity>;
  // What the timeline names and the set does not have: those cuts play nothing
  missing: readonly string[];
  // Hands the characters back to their own animation, once it has ended; they stay loaded, and
  // its enemies, props, effects and lights go
  release(): void;
}

/**
 * Loads the cutscene `id` of the set: the clips, camera tracks, faces and looks its timeline names,
 * attached to the actors, and its enemies, npcs, props, effects and lights, as entities out of sight
 * until it plays. A source the set lacks is listed in `missing`; a file that fails to load throws.
 */
export async function loadHGRPCutscene(
  world: World,
  content: HGRPContent,
  id: string,
  options: HGRPCutsceneLoadOptions,
): Promise<HGRPCutscene> {
  const { assets } = content;
  const row = (await readHGRPCutscenes(assets)).find((candidate) => candidate.id === id);
  const file = row && assets.file(`${HGRP_CUTSCENE_ROOT}/${row.file}`);
  if (!file) throw new Error(`[hgrp] no cutscene ${id} in the asset set`);
  const cutscene = readCutscene(await readJson(file));

  // Whose copies of the shared libraries it reads (HGRPAssetSet.file)
  const reader = `${HGRP_CUTSCENE_ROOT}/${id}`;
  const missing: string[] = [];
  const cast = new Map<string, Entity>();
  const characters: HGRPCharacter[] = [];
  const clips = new Map<string, string>();
  const faces = new Map<string, FacialSampler>();
  const cameras = new Map<string, CameraTrack>();
  const published = new Set(
    content.effects.enabled && cutscene.actors.some(({ kind }) => kind === 'effect')
      ? await listVfxEffects(content.effects.library)
      : [],
  );
  const effects = new Map<string, LoadedVfxEffect>();
  const worn: { assetId: string; vfx: EntityRenderVfxAsset[] }[] = [];
  // What is loaded for this cutscene alone, gone with it
  const own: Entity[] = [];
  // Carried actors wait for whoever carries them
  const performers = new Map<string, Promise<Performer | undefined>>();
  const performerOf = (actor: CutsceneActor): Promise<Performer | undefined> => {
    let performer = performers.get(actor.id);
    if (!performer) {
      performer = loadPerformer(actor);
      performers.set(actor.id, performer);
    }
    return performer;
  };
  const loadPerformer = async (actor: CutsceneActor): Promise<Performer | undefined> => {
    const { kind, asset, carriedBy } = actor;
    if (kind === 'enemy') {
      const library = await content.enemies();
      return library?.enemies[asset] && loadOwn(world, library.source(asset));
    }
    if (kind === 'npc') return loadOwn(world, (await content.npcs())?.source(asset));
    if (kind === 'prop') {
      if (!carriedBy) return loadPiece(world, content, id, actor);
      const carrier = cutscene.actors.find((candidate) => candidate.id === carriedBy.actor);
      const host = carrier && (await performerOf(carrier));
      return host && loadProp(world, content, actor, host);
    }
    const character = await options.character(asset);
    if (!character) return undefined;
    if (!character.entity) throw new Error(`[hgrp] cutscene ${id}: ${asset} is not loaded`);
    return { entity: character.entity, assetId: character.assetId, character };
  };
  const shots = sourcesOf(cutscene.shots);
  const total = cutscene.actors.length + shots.length;
  let done = 0;
  const counted = async (load: Promise<void>) => {
    await load;
    options.onProgress?.(++done, total);
  };
  options.onProgress?.(0, total);
  const loads = await Promise.allSettled(
    [
      ...cutscene.actors.map(async (actor) => {
        if (actor.kind === 'effect') {
          if (!content.effects.enabled) return;
          if (!published.has(actor.asset)) return void missing.push(`effect ${actor.asset}`);
          const loaded = await content.effects.load(actor.asset, reader);
          if (loaded) effects.set(actor.id, loaded);
          return;
        }
        const performer = await performerOf(actor);
        if (!performer) return void missing.push(`${actor.kind} ${actor.asset}`);
        cast.set(actor.id, performer.entity);
        if (performer.character) characters.push(performer.character);
        else own.push(performer.entity);
        const body = await attachBody(content, performer, id, sourcesOf(actor.body));
        for (const [source, clip] of body) {
          if (clip) clips.set(keyOf(actor.id, source), clip);
          else missing.push(`${actor.id}: clip ${source}`);
        }
        const vfx = await dress(content, performer, actor, reader, missing);
        if (vfx.length > 0) worn.push({ assetId: performer.assetId, vfx });
        for (const source of sourcesOf([...actor.face, ...actor.lip])) {
          const face = await faceOf(content, performer, source);
          if (face) faces.set(keyOf(actor.id, source), face);
          else missing.push(`${actor.id}: face ${source}`);
        }
      }),
      ...shots.map(async (source) => {
        const path = hgrpCutsceneFile(id, source);
        if (!assets.file(path)) return void missing.push(`camera ${source}`);
        const track = await readHGRPCameraTrack(assets, path);
        if (!track.fov) throw new Error(`[hgrp] ${path}: a shot without a lens`);
        cameras.set(source, track);
      }),
    ].map(counted),
  );
  const failed = loads.find((load) => load.status === 'rejected');
  if (failed) {
    for (const entity of own) world.removeEntity(entity);
    throw failed.reason;
  }
  for (const source of sourcesOf(cutscene.sounds)) {
    if (!assets.file(hgrpCutsceneFile(id, source))) missing.push(`sound ${source}`);
  }
  for (const character of characters) {
    const cloth = character.entity?.tryGetComponent(ClothComponent);
    if (cloth) cloth.enabled = hgrpClothOn(character, 'own');
  }

  const effectEntities = cutscene.actors.flatMap((actor) => {
    const loaded = effects.get(actor.id);
    if (!loaded) return [];
    // Drawn with the performer it is of; one that stands by itself is seen whoever is in view
    const host = cast.get(actor.carriedBy?.actor ?? '');
    const entityId = addEffectEntity(world, {
      label: `${id}/${actor.id}`,
      visibilityParent: host?.id,
      effect: {
        effect: loaded.effect,
        resources: loaded.resources,
        clock: { kind: 'free', paused: true },
      },
    });
    const entity = world.getEntityById(entityId)!;
    setShown(entity, false);
    cast.set(actor.id, entity);
    return [entity];
  });
  own.push(...effectEntities);
  await preloadEntities(own, [], [], worn);
  const lights = await loadLights(world, content, cutscene, missing);

  return {
    cutscene,
    cast,
    lights,
    missing,
    sources: {
      clip: (actor, source) => clips.get(keyOf(actor, source)),
      camera: (source) => {
        const track = cameras.get(source);
        return track && ((time, out) => sampleCameraTrack(track, time, out));
      },
      facial: (actor, source) => faces.get(keyOf(actor, source)),
      sound: (source) => assets.file(hgrpCutsceneFile(id, source))?.read().then(ownedBuffer),
    },
    release() {
      for (const character of characters) applyHGRPClipCloth(character);
      for (const entity of [...own, ...lights.values()]) world.removeEntity(entity);
    },
  };
}

const keyOf = (actor: string, source: string) => `${actor}\n${source}`;

const sourcesOf = (items: readonly { source: string }[]) => [
  ...new Set(items.map(({ source }) => source)),
];

// An enemy, an npc or a carried prop wears looks on a surface of its own; a character has one
function ownPerformer(world: World, entity: Entity, assetId: string): Performer {
  entity.addComponent(
    world.createComponent(EntityRenderVfxComponent, { clock: { kind: 'free', paused: true } }),
  );
  return { entity, assetId };
}

async function loadOwn(
  world: World,
  source: HGRPLibraryModel | undefined,
): Promise<Performer | undefined> {
  if (!source) return undefined;
  return ownPerformer(world, await loadHGRPLibraryModel(world, source), source.assetId);
}

// A piece of scenery that plays: a model of the cutscene's own folder, in plain PBR materials, or
// in the characters' where a preset beside it says so; one with clips of its own is posed by them
async function loadPiece(
  world: World,
  { assets }: HGRPContent,
  cutscene: string,
  { id, asset, body }: CutsceneActor,
): Promise<Performer | undefined> {
  const path = hgrpCutsceneFile(cutscene, asset);
  const file = assets.file(path);
  if (!file) return undefined;
  const textureOf = (name: string) => {
    const texture = assets.file(`${HGRP_CUTSCENE_ROOT}/textures/${name}`);
    if (!texture) throw new Error(`[hgrp] ${path} wears ${name}, which the set lacks`);
    return texture;
  };
  const presetFile = assets.file(path.replace(/\.glb$/, HGRP_CUTSCENE_PROP_PRESET));
  if (presetFile) {
    const preset = await readJson<HGRPPreset>(presetFile);
    const worn = Object.values(preset.materials).flatMap(({ textures }) => Object.values(textures));
    await loadHGRPModel({
      model: file,
      assetId: path,
      preset,
      textures: Object.fromEntries(worn.map((name) => [name, textureOf(name)])),
      flags: {},
    });
  } else {
    const { materials, pieces } = await assets.json<HGRPCutscenePieces>(
      hgrpCutsceneFile(cutscene, HGRP_CUTSCENE_PIECES),
      HGRP_CUTSCENE_PIECES_SCHEMA,
      COOK,
    );
    const worn = pieces[asset].flatMap((row) => Object.values(materials[row].textures));
    await AssetLoader.loadFamilyModel({
      model: file,
      assetId: path,
      textures: [...new Set(worn)].map(textureOf),
      resolveMaterial: async ({ name }) => ({
        ...(await sceneMaterial(
          materials[Number(name)],
          `${path}:${name}`,
          async (texture) => texture && textureOf(texture).id,
        )),
        customShaderId: 'gltf_material_shader',
      }),
    });
  }
  const entity = world.createEntity('object');
  entity.setLabel(id);
  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: path },
    }),
  );
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );
  if (body.length > 0) {
    entity.addComponent(world.createComponent(SkeletonComponent, {}));
    entity.addComponent(world.createComponent(AnimGraphComponent, {}));
  }
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));
  world.addEntity(entity);
  return { entity, assetId: path };
}

// A model of a character's own folder (`<character>/…/<name>/<name>.glb`), textured from it
async function loadProp(
  world: World,
  { assets, weapons }: HGRPContent,
  { id, asset }: CutsceneActor,
  host: Performer,
): Promise<Performer | undefined> {
  if (!host.character) return undefined;
  const { maxPotential, source } = host.character;
  // A weapon of the library, as the characters mount it, or one of the character's own world weapons
  const weapon = weapons.find((candidate) => asset === `_weapons/${candidate.model}`);
  let assetId: string;
  if (weapon) {
    await loadHGRPWeapon(weapon, false, { maxPotential });
    assetId = hgrpWeaponAssetId(weapon);
  } else {
    const model = assets.file(`${asset}/${asset.split('/').pop()}.glb`);
    const preset = assets.file(`${asset}/preset.json`);
    if (!model || !preset) return undefined;
    // As the character's own world weapons are registered (worldWeapons.ts), to share them
    assetId = `${host.assetId}/${asset.slice(asset.indexOf('/') + 1)}`;
    await loadHGRPModel({
      model,
      assetId,
      preset: await readJson<HGRPPreset>(preset),
      textures: source.textures,
      flags: { maxPotential },
    });
  }
  const entity = createSocketedModel(world, {
    label: id,
    assetId,
    host: host.entity.id,
    // Where it is carried is the timeline's to say, as it plays
    node: 0,
    local: mat4.create(),
    skinned: modelOf({ entity: host.entity, assetId }).nodes !== undefined,
  });
  return ownPerformer(world, entity, assetId);
}

async function loadLights(
  world: World,
  { assets }: HGRPContent,
  { id, lights = [] }: Cutscene,
  missing: string[],
): Promise<Map<string, Entity>> {
  if (lights.length === 0) return new Map();
  const file = assets.file(hgrpCutsceneFile(id, LIGHTS));
  const held = new Map(
    file ? (await readJson<HGRPSceneLight[]>(file)).map((light) => [light.name, light]) : [],
  );
  const found = lights.flatMap(({ source }) => {
    const light = held.get(source);
    if (!light) missing.push(`light ${source}`);
    return light ? [light] : [];
  });
  const entities = addHGRPSceneLights(world, { lights: found }, `cutscene ${id} light`);
  for (const entity of entities) entity.tryGetComponent(LightSource3DComponent)!.weight = 0;
  return new Map(found.map(({ name }, k) => [name, entities[k]]));
}

/**
 * Attaches the body sources to the actor, each a clip of its own for the cutscene: it plays
 * apart from a character's Animator, and so says itself what the Animator's states would
 * (hgrpPerformedClip). By source, the name it plays by, undefined for one the set lacks.
 */
async function attachBody(
  content: HGRPContent,
  performer: Performer,
  id: string,
  sources: readonly string[],
): Promise<Map<string, string | undefined>> {
  const model = modelOf(performer);
  const nameOf = (source: string) => `cutscene/${id}/${source}`;
  const held = (name: string) => model.animations?.find((clip) => clip.name === name);
  const raw = new Map<string, AnimationClip>();
  for (const source of sources) {
    const clip = await bodyClip(content, performer, id, source);
    if (clip) raw.set(source, clip);
  }
  for (const [source, clip] of raw) {
    const name = nameOf(source);
    // Another load of the same cutscene may have attached it already
    if (!held(name)) model.animations!.push(hgrpPerformedClip(clip, name, model.facial));
  }
  return new Map(sources.map((source) => [source, raw.has(source) ? nameOf(source) : undefined]));
}

// The clip a body source names as its file holds it
async function bodyClip(
  content: HGRPContent,
  performer: Performer,
  id: string,
  source: string,
): Promise<AnimationClip | undefined> {
  const model = modelOf(performer);
  const file = content.assets.file(hgrpCutsceneFile(id, source));
  const name = file ? `cutscene/${id}/${source}#file` : source;
  if (file) {
    if (!model.animations?.some((clip) => clip.name === name)) {
      await AssetLoader.loadGLTFClips(performer.assetId, [{ name, source: file, own: true }]);
    }
  } else if (performer.character?.source.clips.some((clip) => clip.name === source)) {
    await ensureHGRPClip(content, performer.character, source);
  } else return undefined;
  const clip = model.animations!.find((candidate) => candidate.name === name);
  if (!clip) throw new Error(`[hgrp] cutscene ${id}: ${source} carries no animation`);
  return clip;
}

// Registers the actor's looks on its surface, and returns them
async function dress(
  content: HGRPContent,
  { entity }: Performer,
  { id, looks = [] }: CutsceneActor,
  reader: string,
  missing: string[],
): Promise<EntityRenderVfxAsset[]> {
  if (looks.length === 0) return [];
  const surface = entity.tryGetComponent(EntityRenderVfxComponent);
  if (!surface) {
    missing.push(`${id}: a surface to wear its looks on`);
    return [];
  }
  const published = new Set(content.effects.library.entityEffects);
  const names = [...new Set(looks.map(({ effect }) => effect))].filter(
    (name) => published.has(name) || void missing.push(`${id}: look ${name}`),
  );
  const loaded = await Promise.all(names.map((name) => content.effects.loadEntity(name, reader)));
  const assets = loaded.flatMap((look) => (look ? [look.asset] : []));
  for (const asset of assets) surface.register(asset);
  return assets;
}

async function faceOf(
  content: HGRPContent,
  performer: Performer,
  source: string,
): Promise<FacialSampler | undefined> {
  const rig = modelOf(performer).facial;
  const name = source.startsWith(EMOTION) ? source.slice(EMOTION.length) : undefined;
  if (!rig || name === undefined) return undefined;
  const library = await content.emotions();
  if (!library?.emotions[name]) return undefined;
  return heldFace(rig, hgrpFacialEmotion(library, rig, name));
}

// An emotion as a face source: its pose, held, in place of the resting one
function heldFace(rig: FacialRig, { pose }: FacialEmotion): FacialSampler {
  return {
    regions: new Set(rig.ctrlRegion),
    pausesBlink: false,
    add: (_time, out) => {
      for (let k = 0; k < out.length; k++) out[k] += pose[k];
    },
  };
}
