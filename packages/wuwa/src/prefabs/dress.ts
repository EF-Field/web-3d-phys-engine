import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import {
  addWardrobeSource,
  dressBody,
  type DressedBody,
  removeWardrobeSource,
  undressBody,
  type WardrobeSource,
} from '@ecs/entities/wardrobe';
import type { Outfit } from '@ecs/wardrobe/outfit';
import { skinToneRatio } from '@ecs/wardrobe/skin';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { ByteSource } from '@renderer/assets/download';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import type { WuwaPreset } from '../formats/preset';
import { followsWuwaBody, WUWA_LEAD_SLOT, wuwaWardrobeItems } from '../readers/wardrobe';
import { createWuwaMaterial, wuwaMaterialKey } from '../render/material/descriptor';
import { loadWuwaModel } from './model';

type SetFile = (path: string) => ByteSource | undefined;

/** A complete body of the set with the wardrobe models it wears items of. */
export interface WuwaDressed {
  dressed: DressedBody;
  preset: WuwaPreset;
  file: SetFile;
  // Each source's preset and files, by the wardrobe model's id
  models: Map<string, WuwaWardrobeModel>;
  // The models of what is drawn now: the outfit asked for may still be loading
  drawn: ReadonlySet<string>;
}

export interface WuwaWardrobeModel {
  source: WardrobeSource;
  assetId: string;
  preset: WuwaPreset;
  // Its clips/index.json below the set's root
  clips: string;
}

/** Where the set keeps a body type's wardrobe, below its root. */
export const wuwaWardrobeIndex = (bodyType: string) => `_wardrobe/${bodyType}/index.json`;

export function wuwaWardrobeFiles(bodyType: string, id: string) {
  const dir = `_wardrobe/${bodyType}/${id}`;
  return {
    model: `${dir}/${id}.glb`,
    preset: `${dir}/preset.json`,
    clips: `${dir}/clips/index.json`,
  };
}

export const wuwaWardrobeAssetId = (id: string) => `wuwa_wardrobe_${id}`;

/** The loaded body `assetId` on `body`, ready to wear its body type's wardrobe. */
export function wuwaDressedBody(
  world: World,
  body: Entity,
  assetId: string,
  preset: WuwaPreset,
  file: SetFile,
): WuwaDressed {
  const model = AssetLoader.getAssetData<'gltf'>(assetId);
  if (!model || !preset.bodyType || !preset.body) {
    throw new Error(`[wuwa] ${preset.character} is no body a wardrobe is worn on`);
  }
  return {
    dressed: {
      world,
      body,
      model,
      shape: preset.body,
      shared: followsWuwaBody,
      leadSlot: WUWA_LEAD_SLOT,
      sources: new Map(),
    },
    preset,
    file,
    models: new Map(),
    drawn: new Set(),
  };
}

/** Loads wardrobe model `id` as a source of the body's, nothing of it drawn until worn. */
export async function loadWuwaWardrobeModel(
  body: WuwaDressed,
  id: string,
  priority?: 'low' | 'normal' | 'high',
): Promise<WuwaWardrobeModel> {
  const known = body.models.get(id);
  if (known) return known;
  const files = wuwaWardrobeFiles(body.preset.bodyType!, id);
  const required = (path: string) => {
    const source = body.file(path);
    if (!source) throw new Error(`[wuwa] the set has no ${path}`);
    return source;
  };
  const assetId = wuwaWardrobeAssetId(id);
  const preset = await loadWuwaModel({
    assetId,
    model: required(files.model),
    preset: required(files.preset),
    file: body.file,
    priority,
  });
  // Two changes of clothes under way may both wear of it
  const again = body.models.get(id);
  if (again) return again;
  const model = AssetLoader.getAssetData<'gltf'>(assetId) as GLTFModel | undefined;
  if (!model || !preset.garments) throw new Error(`[wuwa] ${id} is no wardrobe model`);
  const source = addWardrobeSource(
    body.dressed,
    id,
    assetId,
    model,
    wuwaWardrobeItems(id, preset.garments),
  );
  const loaded = { source, assetId, preset, clips: files.clips };
  body.models.set(id, loaded);
  return loaded;
}

type Rgb = readonly [number, number, number];

// The skin a body is drawn with: the face's, which every other skin worn with it takes
interface WuwaSkin {
  // SkinColor and SkinSubsurfaceColor of the face's material
  color: Rgb;
  subsurface?: readonly number[];
  tone: Rgb;
}

// The skin of the face `model` brings, if it brings one
function faceSkin(model: WuwaWardrobeModel): WuwaSkin | undefined {
  const { preset, source } = model;
  const node = source.items.find((item) => item.slot === WUWA_LEAD_SLOT)?.nodes[0]?.node;
  const slot = preset.sections.find((section) => section.node === node)?.passes[0];
  const colors = slot === undefined ? undefined : preset.materials[slot]?.colors;
  const color = colors?.SkinColor;
  if (!color || !preset.skinTone) return undefined;
  return {
    color: [color[0], color[1], color[2]],
    subsurface: colors.SkinSubsurfaceColor,
    tone: preset.skinTone,
  };
}

// Every material of `preset` that tints skin, drawn on `entity` as `skin` (undefined: as cooked)
function matchSkin(entity: Entity, preset: WuwaPreset, file: SetFile, skin?: WuwaSkin): void {
  const render = entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
  const own = preset.skinTone;
  for (const [name, material] of Object.entries(preset.materials)) {
    const cooked = material.colors.SkinColor;
    if (!cooked) continue;
    const key = wuwaMaterialKey(preset.character, name);
    if (!skin || !own) {
      render.replaceMaterial(key, undefined);
      continue;
    }
    // Skin is drawn as its texture, of its own tone, times SkinColor: the face's SkinColor times
    // the ratio of the face's tone to this skin's draws it as the face's
    const ratio = skinToneRatio(skin.tone, own);
    const color = [skin.color[0] * ratio[0], skin.color[1] * ratio[1], skin.color[2] * ratio[2]];
    const matched = {
      ...preset,
      materials: {
        ...preset.materials,
        [name]: {
          ...material,
          colors: {
            ...material.colors,
            SkinColor: [...color, cooked[3]],
            ...(skin.subsurface && { SkinSubsurfaceColor: skin.subsurface }),
          },
        },
      },
    };
    const id = `skin_${[...color, ...(skin.subsurface ?? [])].map((c) => c.toFixed(4)).join('_')}`;
    render.replaceMaterial(
      key,
      createWuwaMaterial(matched, name, (path) => file(path)?.id, id),
    );
  }
}

/**
 * Draws the body in `outfit` (dressBody), every skin drawn as the face's: the body's and every
 * other model's skin take the face's skin colours, by their own skin tone. Returns the model
 * that plays the character's clips, the face's.
 */
export function dressWuwaBody(
  body: WuwaDressed,
  outfit: Outfit,
  hiddenNodes?: ReadonlySet<string>,
): WuwaWardrobeModel | undefined {
  const { worn, leader } = dressBody(body.dressed, outfit, hiddenNodes);
  const faceOf = worn.find((item) => item.slot === WUWA_LEAD_SLOT)?.source;
  const face = faceOf === undefined ? undefined : body.models.get(faceOf);
  const skin = face && faceSkin(face);
  matchSkin(body.dressed.body, body.preset, body.file, skin);
  for (const model of body.models.values()) {
    matchSkin(model.source.entity, model.preset, body.file, model === face ? undefined : skin);
  }
  body.drawn = new Set(worn.map((item) => item.source));
  return leader && body.models.get(leader.id);
}

/**
 * Takes off stage the models neither drawn nor among `inUse` (what a change still loading wears,
 * who plays the clips), so that their memory is given back.
 */
export function releaseWuwaWardrobeModels(body: WuwaDressed, inUse: ReadonlySet<string>): void {
  for (const [id, { source }] of body.models) {
    if (body.drawn.has(id) || inUse.has(id)) continue;
    body.models.delete(id);
    removeWardrobeSource(body.dressed, source);
  }
}

/** Takes every model of the wardrobe off stage and draws the body whole. */
export function undressWuwaBody(body: WuwaDressed): void {
  undressBody(body.dressed);
  body.models.clear();
  body.drawn = new Set();
}
