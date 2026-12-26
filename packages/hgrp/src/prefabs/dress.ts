import { clothColliderGrowth } from '@animation/cloth/growth';
import type { ClothJson } from '@animation/cloth/cloth';
import { ClothComponent } from '@ecs/components/rendering/ClothComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { World } from '@ecs/core/ecs/World';
import type { Entity } from '@ecs/core/ecs/Entity';
import {
  addWardrobeSource,
  bodyInFigure,
  contourBody,
  createWornEntity,
  dressBody,
  drawWearerWhole,
  type DressedBody,
  releaseUnwornSources,
  undressBody,
  type WardrobeSource,
} from '@ecs/entities/wardrobe';
import { resolveGLTFModel } from '@ecs/systems/animation/skeletonModel';
import { wardrobeItemId, wardrobeItems } from '@ecs/wardrobe/cooked';
import type { BodyContour, BodyEnd } from '@ecs/wardrobe/figure';
import type {
  Outfit,
  WardrobeBody,
  WardrobeEntry,
  WardrobeItem,
  WardrobeItemNode,
} from '@ecs/wardrobe/outfit';
import { attachSkinnedClothRig } from '@renderer/assets/clothWeave';
import { skinnedVertices } from '@renderer/assets/skinnedVertices';
import { type ByteSource, readJson } from '@renderer/assets/download';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';
import type { HGRPContent } from '../content';
import type { HGRPPreset } from '../formats/preset';
import {
  HGRP_WARDROBE_COOK,
  HGRP_WARDROBE_SCHEMA,
  type HGRPWardrobeBody,
  type HGRPWardrobeChest,
  hgrpWardrobeFiles,
  hgrpWardrobeReader,
  hgrpWardrobeTexture,
  type HGRPWardrobeIndex,
  type HGRPWardrobeNeck,
  hgrpWardrobeIndexPath,
  type HGRPNeckTones,
  type HGRPWardrobePreset,
  type HGRPSkinEdge,
} from '../formats/wardrobe';
import {
  followsHGRPBody,
  followsHGRPFace,
  hgrpSkinEdge,
  hgrpSkinMatch,
  isHGRPSkin,
  withHGRPSkinEdge,
} from '../readers/wardrobe';
import { createHGRPMaterialFromPreset, hgrpMaterialKey } from '../render/material';
import { type HGRPCharacter, hgrpCharacterModel } from './character';
import { loadHGRPModel } from './model';

/**
 * The slots of a head. Who a character is does not go by what it wears: the character itself
 * leads the pose, its clips and its voice its own, whatever is drawn of it. Its face (with its
 * brows and eyes, and what the character carries) and its hair are items like any other, and it
 * wears the face of any character of its own set in its place, taking that face's skin. The
 * rig's base body standing as a character has neither, and wears any character's.
 */
export const HGRP_FACE_SLOT = 'face';
export const HGRP_HAIR_SLOT = 'hair';
/**
 * The slot of the body's chest: what it holds is no model but an outline the body takes and what is
 * worn on it follows. Empty, the body has that of the model its clothes are of where there is one
 * (chestWorn), else its own.
 */
export const HGRP_CHEST_SLOT = 'chest';
// What is worn on a chest, the first of these worn telling whose it is
const ON_CHEST = ['top', 'dress', 'outfit', 'undertop'];
const SELF = 'self';
const OWN_PREFIX = 'hgrp_';
// The sources whose faces go on the set's bodies: its own characters, and the heads fitted to them
const FACES = /^(hgrp_|azur_head_)/;
const everyJoint = () => true;

/**
 * A loaded character with the wardrobe that fits it and the models it wears items of.
 *
 * On a rig with a base body (HGRPWardrobeIndex.base) the character starts as the set has it,
 * wearing its own clothes (`outfit`: the items its own cut model brings). The first change puts
 * the base body on stage under its head (`dressed`), and from then on everything below the head
 * is items worn on that body. On a rig without one the items are worn over the character's own
 * body and clothes, `dressed` from the start; so they are on the rig's base body standing as a
 * character (`self`), which is that body.
 */
export interface HGRPWardrobe {
  world: World;
  character: Entity;
  dressed: DressedBody | undefined;
  rig: string;
  skinTone: HGRPWardrobeBody['skinTone'];
  // The same where its neck ends
  neckTone: HGRPWardrobeBody['neckTone'];
  neckTones: HGRPWardrobeBody['neckTones'];
  // How the base body ends in its neck; undefined, as in its rig's
  neck: HGRPWardrobeBody['neck'];
  faceTone: HGRPWardrobeBody['faceTone'];
  // How it differs from the base body
  figure: HGRPWardrobeBody['figure'];
  sources: HGRPWardrobeIndex['sources'];
  catalog: readonly WardrobeEntry[];
  models: Map<string, HGRPWardrobeModel>;
  // The chests the body can be given, by item; its own has no contour
  chests: ReadonlyMap<string, { depth?: number; contour?: BodyContour }>;
  outfit: Outfit;
  // The sources of what is drawn now: `outfit` may be a change still loading
  drawn: ReadonlySet<string>;
  // What it wears as the set has it: on a base body, its own clothes
  own: Outfit;
  // The wardrobe model cut from the character's own
  ownSource: string;
  base: HGRPWardrobeIndex['base'];
  // The base body it is worn on, of its own or under its head: what `parts` are of
  bodyId: string | undefined;
  // The items that are that body where `outfit` has none in their slots
  parts: Outfit;
  // The base body on stage, once the wardrobe is entered
  body: HGRPWornModel | undefined;
  entering: Promise<void> | undefined;
  // The base body standing as a character: its own model, whose skin follows the face it wears
  self: HGRPWornModel | undefined;
  // The character's own hair
  hair: readonly WardrobeItemNode[];
  // The nodes of the character's model its own garments are cut from
  cut: ReadonlySet<string>;
  // What of its body is head, of a body that goes on over the back of the head: worn with its face
  head: readonly WardrobeItemNode[];
}

/** A model of the wardrobe on stage. */
export interface HGRPWornModel {
  entity: Entity;
  assetId: string;
  preset: Omit<HGRPWardrobePreset, 'textures'>;
  textures: Readonly<Record<string, ByteSource>>;
}

export interface HGRPWardrobeModel extends HGRPWornModel {
  source: WardrobeSource;
}

function hairNode({
  node,
  triangles,
}: NonNullable<HGRPWardrobeBody['hair']>[number]): WardrobeItemNode {
  if (triangles === undefined) return { node };
  const bits = atob(triangles);
  const marked: number[] = [];
  for (let t = 0; t < bits.length * 8; t++) {
    if ((bits.charCodeAt(t >> 3) >> (t & 7)) & 1) marked.push(t);
  }
  return { node, triangles: Uint32Array.from(marked) };
}

export const hgrpWardrobeAssetId = (rig: string, id: string) => `hgrp_wardrobe_${rig}_${id}`;

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

const bodySeam = ({ node, hides, vertices, places, toned, shares }: HGRPWardrobeNeck): BodyEnd => ({
  node,
  hides: bytesOf(hides),
  vertices: new Uint32Array(bytesOf(vertices).buffer),
  places: new Float32Array(bytesOf(places).buffer),
  toned: toned === undefined ? undefined : new Uint32Array(bytesOf(toned).buffer),
  shares: shares === undefined ? undefined : bytesOf(shares),
});

// Metres of one unit of a chest's offsets
const CHEST_UNIT = 1e-4;

function chestContour({ stations, sectors, offsets, worn, slide }: HGRPWardrobeChest): BodyContour {
  const metres = (units: string) =>
    Array.from(new Int16Array(bytesOf(units).buffer), (unit) => unit * CHEST_UNIT);
  const up = slide === undefined ? undefined : metres(slide);
  const contour = (units: string) => ({
    part: 'torso',
    stations,
    sectors,
    offsets: metres(units),
    slide: up,
  });
  return { body: contour(offsets), worn: contour(worn ?? offsets) };
}

/**
 * The wardrobe that fits the loaded `character`, nothing of it loaded; undefined for a
 * character the set has none for. The character plays its own clips and poses what it wears.
 */
export async function openHGRPWardrobe(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<HGRPWardrobe | undefined> {
  const path = character.source.wardrobePath;
  const model = hgrpCharacterModel(character);
  if (!path || !model || !character.entity) return undefined;
  const { assets } = content;
  const body = await assets.json<HGRPWardrobeBody>(path, HGRP_WARDROBE_SCHEMA, HGRP_WARDROBE_COOK);
  const index = await assets.json<HGRPWardrobeIndex>(
    hgrpWardrobeIndexPath(body.rig),
    HGRP_WARDROBE_SCHEMA,
    HGRP_WARDROBE_COOK,
  );
  const ownSource = `${OWN_PREFIX}${character.label}`;
  // The base a character's body gives way to; the base body itself wears on its own model
  const base = body.base || !body.cut ? undefined : index.base;
  const hair = base ? (body.hair ?? []).map(hairNode) : [];
  const head = (slot: string) => slot === HGRP_FACE_SLOT || slot === HGRP_HAIR_SLOT;
  // The base body is what the rest is worn on: worn over itself it would hide its own parts
  const items = index.items.filter((item) => item.source !== index.base?.source);
  const catalog: WardrobeEntry[] = body.base
    ? items
    : items.filter((item) =>
        base
          ? head(item.slot)
            ? item.source !== ownSource && (item.slot === HGRP_HAIR_SLOT || FACES.test(item.source))
            : true
          : !head(item.slot),
      );
  if (base) {
    catalog.push({
      id: wardrobeItemId(SELF, HGRP_FACE_SLOT),
      slot: HGRP_FACE_SLOT,
      source: SELF,
    });
  }
  if (hair.length > 0) {
    catalog.push({
      id: wardrobeItemId(SELF, HGRP_HAIR_SLOT),
      slot: HGRP_HAIR_SLOT,
      source: SELF,
    });
  }
  const chests = (base || body.base ? index.base?.chests : undefined) ?? [];
  for (const { id } of chests) {
    catalog.push({
      id: wardrobeItemId(id, HGRP_CHEST_SLOT),
      slot: HGRP_CHEST_SLOT,
      source: id,
    });
  }
  // Its own, to keep in clothes that bring another
  const ownChest = base && chests.length > 0 ? wardrobeItemId(SELF, HGRP_CHEST_SLOT) : undefined;
  if (ownChest) catalog.push({ id: ownChest, slot: HGRP_CHEST_SLOT, source: SELF });
  const ownOutfit: Outfit = base
    ? Object.fromEntries(
        catalog
          .filter(({ id, source }) => (source === ownSource || source === SELF) && id !== ownChest)
          .map((item) => [item.slot, item.id]),
      )
    : {};
  const self = body.base
    ? {
        entity: character.entity,
        assetId: character.assetId,
        preset: {
          ...(await readJson<HGRPPreset>(character.source.preset)),
          garments: [],
        },
        textures: character.source.textures,
      }
    : undefined;
  const dressed: DressedBody | undefined = base
    ? undefined
    : {
        world,
        body: character.entity,
        model,
        shape: unclothed(body.body),
        shared: followsHGRPBody,
        stance: body.base ? index.base?.stance : undefined,
        ownSource,
        seam: body.base && index.base?.neck ? bodySeam(index.base.neck) : undefined,
        figures:
          body.base && index.base?.grid ? { grid: index.base.grid, drawn: new Map() } : undefined,
        sources: new Map(),
      };
  // The base body has skin in the place of its plain layers that only what it wears bares
  if (dressed && body.base) dressBody(dressed, {});
  return {
    world,
    character: character.entity,
    dressed,
    rig: body.rig,
    skinTone: body.skinTone,
    neckTone: body.neckTone,
    neckTones: body.neckTones,
    neck: body.neck,
    faceTone: body.faceTone,
    figure: body.figure,
    sources: [
      ...index.sources,
      ...chests.map(({ id }) => ({ id })),
      ...(base ? [{ id: SELF }] : []),
    ],
    catalog,
    models: new Map(),
    chests: new Map([
      ...chests.map((chest): [string, { depth?: number; contour?: BodyContour }] => [
        wardrobeItemId(chest.id, HGRP_CHEST_SLOT),
        { depth: chest.depth, contour: chestContour(chest) },
      ]),
      ...(ownChest ? [[ownChest, {}] as const] : []),
    ]),
    outfit: ownOutfit,
    drawn: new Set(),
    own: ownOutfit,
    ownSource,
    base,
    bodyId: base || body.base ? index.base?.source : undefined,
    parts: (base || body.base ? index.base?.parts : undefined) ?? {},
    body: undefined,
    entering: undefined,
    self,
    hair,
    cut: new Set(body.cut),
    head: base ? (body.head ?? []).map(hairNode) : [],
  };
}

async function loadWardrobeModel(
  content: HGRPContent,
  { rig, sources }: Pick<HGRPWardrobe, 'rig' | 'sources'>,
  id: string,
  priority?: 'low' | 'normal' | 'high',
) {
  const { assets } = content;
  const presetHome = sources.find((source) => source.id === id)?.home;
  const presetFile = assets.file(hgrpWardrobeFiles(presetHome ?? rig, id).preset);
  if (!presetFile) throw new Error(`[hgrp] the set has no wardrobe model ${id}`);
  const cooked = await readJson<HGRPWardrobePreset>(presetFile);
  const home = cooked.model ?? presetHome ?? rig;
  const assetId = hgrpWardrobeAssetId(home, id);
  // A source is cooked once for each rig under one name, its materials made from that rig's
  // own: they are told apart by the model they are of, as its geometry is
  const preset = { ...cooked, character: assetId };
  const modelFile = assets.file(hgrpWardrobeFiles(cooked.geometry ?? home, id).model);
  if (!modelFile) throw new Error(`[hgrp] the set has no wardrobe model ${id}`);
  const textures: Record<string, ByteSource> = {};
  for (const [name, file] of Object.entries(cooked.textures)) {
    const source = assets.file(hgrpWardrobeTexture(file), hgrpWardrobeReader(id));
    if (!source) throw new Error(`[hgrp] the set lacks texture ${name} of wardrobe model ${id}`);
    textures[name] = source;
  }
  await loadHGRPModel({
    model: modelFile,
    assetId,
    preset,
    textures,
    priority,
  });
  const model = AssetLoader.getAssetData<'gltf'>(assetId);
  if (!model) throw new Error(`[hgrp] wardrobe model ${id} loaded but is not registered`);
  return { assetId, home, model, preset, textures };
}

// Puts the rig's base body on stage under the character's head: from here on the character is
// its head, the body, and what the body wears
async function enterWardrobe(
  content: HGRPContent,
  wardrobe: HGRPWardrobe,
  base: NonNullable<HGRPWardrobeIndex['base']>,
  priority?: 'low' | 'normal' | 'high',
): Promise<void> {
  const { world, character } = wardrobe;
  const { assetId, model, preset, textures } = await loadWardrobeModel(
    content,
    wardrobe,
    base.source,
    priority,
  );
  const characterModel = resolveGLTFModel(character);
  if (!characterModel) throw new Error(`[hgrp] ${character.getLabel()} has no model to dress`);
  const entity = createWornEntity(world, character, `${character.getLabel()}/body`, assetId);
  const hair = new Set(wardrobe.hair.map(({ node }) => node));
  const face = characterModel.instances
    .map(({ node }) => characterModel.nodes?.[node]?.name)
    .filter(
      (name): name is string => name !== undefined && !wardrobe.cut.has(name) && !hair.has(name),
    );
  wardrobe.body = { entity, assetId, preset, textures };
  const neck = neckOf(wardrobe);
  wardrobe.dressed = {
    world,
    body: entity,
    model,
    shape: unclothed(base.shape),
    shared: followsHGRPBody,
    lead: SELF,
    stance: base.stance,
    ownSource: wardrobe.ownSource,
    seam: neck && bodySeam(neck),
    figures: base.grid && {
      grid: base.grid,
      wearer: wardrobe.figure?.shape,
      drawn: new Map(),
    },
    sources: new Map([
      [
        SELF,
        {
          id: SELF,
          entity: character,
          model: characterModel,
          kept: true,
          items: [
            {
              id: wardrobeItemId(SELF, HGRP_FACE_SLOT),
              slot: HGRP_FACE_SLOT,
              source: SELF,
              nodes: [...[...new Set(face)].map((node) => ({ node })), ...wardrobe.head],
            },
            {
              id: wardrobeItemId(SELF, HGRP_HAIR_SLOT),
              slot: HGRP_HAIR_SLOT,
              source: SELF,
              nodes: wardrobe.hair,
            },
          ],
        },
      ],
    ]),
  };
}

/**
 * Makes the wardrobe ready to dress the character: on a rig with a base body, the body loaded
 * and on stage, still hidden.
 */
export async function enterHGRPWardrobe(
  content: HGRPContent,
  wardrobe: HGRPWardrobe,
  priority?: 'low' | 'normal' | 'high',
): Promise<void> {
  if (!wardrobe.base || wardrobe.dressed) return;
  wardrobe.entering ??= enterWardrobe(content, wardrobe, wardrobe.base, priority);
  await wardrobe.entering;
}

// The plain layers a base body has on while unclothed, by region, and the slots of what is worn
// in the place of each: underwear of its own slot, and the clothes that leave no room for any
const UNDERLAYERS: Readonly<Record<string, readonly string[]>> = {
  undertop: ['undertop', 'top', 'dress'],
  // A skirt, a dress, or a top that comes down over the hips leaves them to what is worn under it.
  // One made in one piece with its own bottom covers them, and hides them by that (`hides`).
  undershorts: ['underbottom', 'bottoms'],
};
const unclothed = (shape: WardrobeBody): WardrobeBody => ({
  ...shape,
  nodes: shape.nodes.map((node) => ({
    ...node,
    wornUnder: UNDERLAYERS[node.region],
  })),
});

// The cook names what an item takes of a character's own model `self:<character>`, the model
// being another than the wardrobe's of that character: here it is the wearer's, the source SELF
const SELF_OF = 'self:';
function ofWearer(items: WardrobeItem[], ownSource: string): WardrobeItem[] {
  const wearer = `${SELF_OF}${ownSource.slice(OWN_PREFIX.length)}`;
  return items.map((item) =>
    item.takes?.[wearer] ? { ...item, takes: { ...item.takes, [SELF]: item.takes[wearer] } } : item,
  );
}

/** Loads wardrobe model `id` as a source of the character's, nothing of it drawn until worn. */
export async function loadHGRPWardrobeModel(
  content: HGRPContent,
  wardrobe: HGRPWardrobe,
  id: string,
  priority?: 'low' | 'normal' | 'high',
): Promise<HGRPWardrobeModel> {
  await enterHGRPWardrobe(content, wardrobe, priority);
  const known = wardrobe.models.get(id);
  if (known) return known;
  const dressed = wardrobe.dressed!;
  const { assetId, home, model, preset, textures } = await loadWardrobeModel(
    content,
    wardrobe,
    id,
    priority,
  );
  // The chains of a garment cut from a character's own clothes are those of that character's cloth,
  // which a model fitted to another build brings as it is on that body
  const clothFile = id.startsWith(OWN_PREFIX)
    ? (content.assets.file(hgrpWardrobeFiles(home, id).cloth) ??
      content.assets.file(`${id.slice(OWN_PREFIX.length)}/cloth.json`))
    : undefined;
  const cloth = clothFile && (await readJson<ClothJson>(clothFile));
  const again = wardrobe.models.get(id);
  if (again) return again;
  if (cloth) attachSkinnedClothRig(model, cloth, { weave: true });
  const source = addWardrobeSource(
    dressed,
    id,
    assetId,
    model,
    ofWearer(wardrobeItems(id, preset.garments), wardrobe.ownSource).map((item) =>
      item.slot === HGRP_FACE_SLOT && preset.neck ? { ...item, seam: bodySeam(preset.neck) } : item,
    ),
    {
      // The character's own clothes move by every joint its clips key, their own chains too;
      // another character's face by the joints of a face besides, which the set names alike
      shared: id === wardrobe.ownSource ? everyJoint : FACES.test(id) ? followsHGRPFace : undefined,
      madeOn: preset.figure?.shape,
      chains: preset.chains && ((joint) => preset.chains![joint]),
      cloth: {
        // What hangs from anything worn is simulated while the character's own cloth is
        wearer: wardrobe.character.id,
        // The colliders of a garment's own cloth are made to the body of the character it was
        // made for
        colliderGrowth:
          cloth && dressed.figures
            ? clothColliderGrowth(
                model,
                model.cloth!,
                dressed.model,
                dressed.shared,
                skinnedVertices(bodyInFigure(dressed, preset.figure?.shape)),
                skinnedVertices(bodyInFigure(dressed, dressed.figures.wearer)),
              )
            : undefined,
      },
    },
  );
  // Chains that move as their game has them bring their own damping
  const chains = preset.chains && source.entity.tryGetComponent(ClothComponent);
  if (chains) chains.swingDamping = 0;
  const loaded = { source, entity: source.entity, assetId, preset, textures };
  wardrobe.models.set(id, loaded);
  return loaded;
}

/** What is drawn of the wardrobe in `outfit`: the body's parts where it has nothing of their slots. */
const onBody = (wardrobe: HGRPWardrobe, outfit: Outfit): Outfit => ({
  ...wardrobe.parts,
  ...outfit,
});

/** The sources to load (loadHGRPWardrobeModel) for the character to be drawn in `outfit`. */
export function hgrpWornSources(wardrobe: HGRPWardrobe, outfit: Outfit): Set<string> {
  const worn = new Set(Object.values(onBody(wardrobe, outfit)));
  return new Set(
    wardrobe.catalog
      .filter(({ id }) => worn.has(id) && !wardrobe.chests.has(id))
      .map(({ source }) => source),
  );
}

/** The models of `sources` still to load (loadHGRPWardrobeModel): the character itself is none. */
export const hgrpWardrobeMissing = (wardrobe: HGRPWardrobe, sources: Iterable<string>): string[] =>
  [...sources].filter((source) => source !== SELF && !wardrobe.models.has(source));

/** The entities the wardrobe put on stage: the base body and the models worn from. */
export function hgrpWardrobeEntities(wardrobe: HGRPWardrobe): Entity[] {
  const models = [...wardrobe.models.values()].map((model) => model.entity);
  return wardrobe.body ? [wardrobe.body.entity, ...models] : models;
}

/**
 * The tone a character's base body and what is worn on it are drawn in for the body's neck to
 * be of one colour with the character's where the two meet: the character's skin there, by how
 * much lighter or darker the body's own is there than over the whole of it.
 */
function seamTone(wardrobe: HGRPWardrobe): HGRPWardrobe['skinTone'] {
  const body = wardrobe.body?.preset;
  const { neckTone } = wardrobe;
  if (!neckTone || !body?.neckTone || !body.skinTone) return undefined;
  const [r, g, b] = neckTone.map((tone, k) => (tone * body.skinTone![k]) / body.neckTone![k]);
  return [r, g, b];
}

// What tells the colour of the skin an outfit was made beside, the first of these worn
const TELLING_SLOTS = ['top', 'dress', 'outfit', 'undertop', 'bottoms', 'skirt', 'underbottom'];
// How much of the skin beside clothes is that of the character they are of, the rest being the
// wearer's face
const OWNERS_SHARE = 0.7;
// How much lighter than the face the skin may get: pale clothes leave dark skin dark
const MOST_LIGHTER = 1.8;

type Tone = NonNullable<HGRPWardrobe['skinTone']>;

const skinToneOf = ({ figure, skinTone }: HGRPWornModel['preset']) =>
  figure?.skin?.tone ?? skinTone;

// The skin of the character a model's clothes are of
const ownerToneOf = (preset: HGRPWornModel['preset']) => preset.ownerTone ?? skinToneOf(preset);

// The model of the clothes that tell the colour of the skin
function tellingClothes(wardrobe: HGRPWardrobe, outfit: Outfit): HGRPWornModel | undefined {
  for (const slot of TELLING_SLOTS) {
    const item = wardrobe.catalog.find(({ id }) => id === outfit[slot]);
    const model = item && wardrobe.models.get(item.source);
    if (model && ownerToneOf(model.preset)) return model;
  }
  return undefined;
}

const luminance = ([r, g, b]: Tone) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

// The neck stays the face's, by the body's seam: from there on the skin goes over into this. It
// gets no darker than the face, and is held to MOST_LIGHTER as a whole, so that its hue stays.
function besideClothes(face: Tone, owner: Tone | undefined): Tone {
  if (!owner || luminance(owner) <= luminance(face)) return face;
  const mix = (k: number) => face[k] + (owner[k] - face[k]) * OWNERS_SHARE;
  const mixed: Tone = [mix(0), mix(1), mix(2)];
  const times = Math.min(1, (luminance(face) * MOST_LIGHTER) / luminance(mixed));
  return [mixed[0] * times, mixed[1] * times, mixed[2] * times];
}

// The maps a skin's light and shadow are coloured by, of which each character has its own
const SKIN_SHADE = ['_DiffRampMap', '_ShadowLutTex'] as const;

interface SkinShade {
  names: Record<string, string>;
  textures: HGRPWornModel['textures'];
}

// Those of the body: a part made on another character's would show the same colour as another
function skinShade({ preset, textures }: HGRPWornModel): SkinShade | undefined {
  const skin = Object.values(preset.materials).find(isHGRPSkin);
  if (!skin) return undefined;
  const names = Object.fromEntries(
    SKIN_SHADE.flatMap((slot) => (skin.textures[slot] ? [[slot, skin.textures[slot]]] : [])),
  );
  const files = Object.values(names);
  return {
    names,
    textures: Object.fromEntries(Object.entries(textures).filter(([file]) => files.includes(file))),
  };
}

const neckOf = ({ neck, base }: HGRPWardrobe): HGRPWardrobeNeck | undefined => neck ?? base?.neck;

// A body's skin at its neck and the wearer's there, each at the front and at the back
interface NeckMatch {
  own: HGRPNeckTones;
  to: HGRPNeckTones;
  // The z of its back and of its front
  depth: readonly [number, number];
}

// Under a face that brings no neck for the body one tone is known, the mean about the neck
function neckMatch(wardrobe: HGRPWardrobe, worn?: HGRPWornModel['preset']): NeckMatch | undefined {
  const neck = worn?.neck ?? neckOf(wardrobe);
  const tones = worn ? worn.neck && worn.neckTones : wardrobe.neckTones;
  if (neck?.tones && neck.depth && tones) return { own: neck.tones, to: tones, depth: neck.depth };
  const to = worn ? worn.neckTone : wardrobe.neckTone;
  if (!neck?.tone || !to) return undefined;
  return {
    own: { front: neck.tone, back: neck.tone },
    to: { front: to, back: to },
    depth: [0, 1],
  };
}

// Every skin material of `model` drawn in the wearer's skin tone, and its body's with `edge`
function matchSkin(
  model: HGRPWornModel,
  wearer: HGRPWardrobe['skinTone'],
  edge: HGRPSkinEdge | undefined,
  neck?: NeckMatch,
  shade?: SkinShade,
): void {
  const { preset } = model;
  const textures = { ...shade?.textures, ...model.textures };
  const skin = skinToneOf(preset);
  wearer = preset.wearerTone ?? wearer;
  if (!wearer || !skin) return;
  const render = model.entity.getComponent<MeshRenderComponent>(MeshRenderComponent.componentName);
  // From the neck's own colour, drawn in the wearer's tone, to the wearer's there
  const tintAt = ({ own, to, depth }: NeckMatch, end: keyof HGRPNeckTones) =>
    hgrpSkinMatch(
      [1, 1, 1, depth[end === 'back' ? 0 : 1]],
      to[end],
      own[end].map((tone, k) => (tone * wearer![k]) / skin[k]),
    );
  const neckTints = neck && {
    _NeckTint: tintAt(neck, 'front'),
    _NeckTintBack: tintAt(neck, 'back'),
  };
  for (const [name, own] of Object.entries(preset.materials)) {
    if (!isHGRPSkin(own)) continue;
    const edged = withHGRPSkinEdge(own, edge);
    const material = { ...edged, textures: { ...edged.textures, ...shade?.names } };
    const matched = {
      ...material,
      colors: {
        ...material.colors,
        _BaseColor: hgrpSkinMatch(material.colors._BaseColor ?? [1, 1, 1, 1], wearer, skin),
        ...neckTints,
      },
    };
    const descriptor = createHGRPMaterialFromPreset(
      preset.character,
      name,
      matched,
      (file) => textures[file]?.id,
    );
    descriptor.materialKey = `${descriptor.materialKey}_${material.textures._DiffRampMap}_${material.textures._ShadowLutTex}_on_${wearer
      .map((channel) => channel.toFixed(4))
      .join('_')}${edge ? `_edge_${[...edge.color, edge.scale].join('_')}` : ''}${
      neckTints
        ? `_neck_${Object.values(neckTints)
            .flat()
            .map((channel) => channel.toFixed(4))
            .join('_')}`
        : ''
    }`;
    render.replaceMaterial(hgrpMaterialKey(preset.character, name), descriptor);
  }
}

/**
 * The chest the body has in `outfit`: the one chosen, else that of the model the clothes on it are
 * of. A model's chest is named after it (`<game>_chest_<model>`), as its clothes are
 * (`<game>_<model>`, with `_` and more where they are made for another body).
 */
function chestWorn({ catalog, chests }: HGRPWardrobe, outfit: Outfit): BodyContour | undefined {
  const chosen = chests.get(outfit[HGRP_CHEST_SLOT]);
  if (chosen) return chosen.contour;
  const worn = ON_CHEST.map((slot) => outfit[slot]).find(Boolean);
  const clothes = catalog.find(({ id }) => id === worn)?.source;
  if (!clothes) return undefined;
  const [game, model] = clothes.split('_');
  return chests.get(wardrobeItemId(`${game}_chest_${model}`, HGRP_CHEST_SLOT))?.contour;
}

/**
 * Whether `outfit` is all of the character's own and nothing else: drawn as the set has it, its
 * complete model, whose skin the base body under its clothes only comes near.
 */
export function isHGRPOwnOutfit({ base, own }: HGRPWardrobe, outfit: Outfit): boolean {
  if (!base) return false;
  const ownChest = wardrobeItemId(SELF, HGRP_CHEST_SLOT);
  const worn = Object.entries(outfit).filter(([, item]) => item && item !== ownChest);
  return (
    worn.length === Object.keys(own).length && worn.every(([slot, item]) => own[slot] === item)
  );
}

/**
 * Draws the character in `outfit` (dressBody): on a base body, its head over the body and what
 * the body wears; without one, its body and own clothes where the items worn leave them. Every
 * worn model's skin is drawn in the character's skin tone. Every source of an item of `outfit`
 * has to be loaded.
 */
export function dressHGRPCharacter(wardrobe: HGRPWardrobe, outfit: Outfit): void {
  const { dressed } = wardrobe;
  if (!dressed) throw new Error('[hgrp] the wardrobe is dressed before its base body is loaded');
  if (isHGRPOwnOutfit(wardrobe, outfit)) {
    drawWearerWhole(dressed);
    for (const { entity } of wardrobe.models.values()) {
      const cloth = entity.tryGetComponent(ClothComponent);
      if (cloth) cloth.enabled = false;
    }
    wardrobe.outfit = outfit;
    wardrobe.drawn = hgrpWornSources(wardrobe, outfit);
    return;
  }
  contourBody(dressed, chestWorn(wardrobe, outfit));
  dressBody(
    dressed,
    wardrobe.base
      ? {
          [HGRP_FACE_SLOT]: wardrobeItemId(SELF, HGRP_FACE_SLOT),
          ...onBody(wardrobe, outfit),
        }
      : onBody(wardrobe, outfit),
  );
  const sources = hgrpWornSources(wardrobe, outfit);
  // The skin is the face's: of a face that is not the character's own, that face's
  const face = wardrobe.catalog.find((item) => item.id === outfit[HGRP_FACE_SLOT]);
  const worn = face && wardrobe.models.get(face.source)?.preset;
  const faceTone =
    worn?.figure?.skin?.tone ??
    worn?.skinTone ??
    wardrobe.faceTone ??
    wardrobe.figure?.skin?.tone ??
    seamTone(wardrobe) ??
    wardrobe.skinTone;
  // Beside its own clothes, with its own face, the skin keeps the colour the set has it in
  const clothes = tellingClothes(wardrobe, outfit);
  const own = !worn && clothes === wardrobe.models.get(wardrobe.ownSource) ? clothes : undefined;
  const tone = own
    ? skinToneOf(own.preset)
    : faceTone && besideClothes(faceTone, clothes && ownerToneOf(clothes.preset));
  const edge =
    worn?.figure?.edge ??
    wardrobe.figure?.edge ??
    (wardrobe.self && hgrpSkinEdge(wardrobe.self.preset.materials));
  if (wardrobe.self) matchSkin(wardrobe.self, tone, edge);
  const shaded = own ?? wardrobe.body;
  const shade = shaded && skinShade(shaded);
  if (wardrobe.body) {
    matchSkin(wardrobe.body, tone, edge, neckMatch(wardrobe, worn), shade);
  }
  for (const model of wardrobe.models.values()) {
    const isHead = model === (face && wardrobe.models.get(face.source));
    matchSkin(model, tone, edge, undefined, isHead ? undefined : shade);
  }
  wardrobe.outfit = outfit;
  wardrobe.drawn = sources;
}

/**
 * Takes off stage the models worn neither in what is drawn nor in the outfit asked for, so that
 * their memory is given back: a phone has room for a few outfits only.
 */
export function releaseHGRPWardrobeModels(wardrobe: HGRPWardrobe): void {
  const { dressed, drawn, models, world } = wardrobe;
  const keep = new Set([...drawn, ...hgrpWornSources(wardrobe, wardrobe.outfit)]);
  const released = new Set(dressed ? releaseUnwornSources(dressed, keep) : []);
  for (const [id, { source, entity }] of models) {
    if (released.has(source)) {
      models.delete(id);
      continue;
    }
    // One that finished loading after the wardrobe was left is of a body no longer there
    if (dressed?.sources.get(id) === source) continue;
    models.delete(id);
    world.removeEntity(entity);
  }
}

/** Takes the wardrobe's models off stage and draws the character as the set has it. */
export function closeHGRPWardrobe(wardrobe: HGRPWardrobe): void {
  if (wardrobe.dressed) {
    contourBody(wardrobe.dressed, undefined);
    undressBody(wardrobe.dressed);
  }
  if (wardrobe.body) {
    wardrobe.world.removeEntity(wardrobe.body.entity);
    wardrobe.body = undefined;
    wardrobe.dressed = undefined;
    wardrobe.entering = undefined;
  }
  wardrobe.models.clear();
  wardrobe.outfit = wardrobe.own;
  wardrobe.drawn = new Set();
}
