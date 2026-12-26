import type { HGRPWardrobe } from './dress';
import { readJson } from '@renderer/assets/download';
import { Mesh3DComponent } from '@ecs/components/physics/mesh/Mesh3DComponent';
import { Transform3DComponent } from '@ecs/components/physics/Transform3DComponent';
import { WeatherExposureComponent } from '@ecs/components/environment/WeatherExposureComponent';
import { AnimCurvesComponent } from '@ecs/components/rendering/AnimCurvesComponent';
import { AnimEventsComponent } from '@ecs/components/rendering/AnimEventsComponent';
import { AnimGraphComponent } from '@ecs/components/rendering/AnimGraphComponent';
import { ClothComponent } from '@ecs/components/rendering/ClothComponent';
import { FacialComponent } from '@ecs/components/rendering/FacialComponent';
import { ModelBoundsComponent } from '@ecs/components/rendering/ModelBoundsComponent';
import { ParameterVisibilityComponent } from '@ecs/components/rendering/ParameterVisibilityComponent';
import { SkeletonComponent } from '@ecs/components/rendering/SkeletonComponent';
import { MeshRenderComponent } from '@ecs/components/rendering/render/MeshRenderComponent';
import type { CastVisibility } from '@ecs/components/rendering/ParameterToggleComponent';
import type { Entity } from '@ecs/core/ecs/Entity';
import type { World } from '@ecs/core/ecs/World';
import { preloadEntities } from '@ecs/systems/rendering/preload';
import { animatorHash } from '@animation/clip/parameters';
import type { ClothJson } from '@animation/cloth/cloth';
import { attachFacialRig } from '@animation/facial/facial';
import { hgrpFacialEmotion } from '../readers/emotion';
import { attachHumanoidRig } from '@animation/humanoid/binding';
import { nodePaths } from '@animation/rig';
import { attachSkinnedClothRig } from '@renderer/assets/clothWeave';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { type ModelBounds, modelBounds } from '@renderer/assets/modelBounds';
import type { HGRPCharacterFlags } from '../render/material/descriptor';
import type { HGRPPreset } from '../formats/preset';
import { setHGRPGateEnabled } from '../render/material/shadingState';
import { AssetLoader, type AssetLoadProgress } from '@renderer/webGPU/core/AssetLoader';
import { loadHGRPModel } from './model';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import type { HGRPCharacterSource } from '../assets/sources';
import type { HGRPContent } from '../content';
import type { HGRPClipTag } from '../formats/clips';
import type { HGRPAttachmentLayout } from '../formats/attachments';
import type { HGRPMontageClip } from '../formats/battle';
import { attachHGRPAnimator, loadHGRPPropClips } from './animator';
import { hgrpPerformedClip } from '../readers/performedClip';
import { hgrpClipFit } from './clipFit';
import { readHGRPRecruitClip } from './recruitClips';
import { attachHGRPClipEffects, prepareHGRPClipEffects } from './clipEffects';
import {
  attachHGRPDisplayEffects,
  type HGRPCharacterDisplayEffects,
  hgrpDisplayEffects,
  setHGRPPotentialEffects,
} from './displayEffects';
import { loadHGRPLightRig } from './lightRig';
import type { HGRPGain, HGRPPhysique } from '../physique/physique';
import type { HGRPSkillVfx } from './skills';
import type { HGRPCharacterSounds } from './sounds';

/** The formation / team screen's clips. */
export const HGRP_TEAM_CLIPS: readonly HGRPClipTag[] = ['team'];
const CUTSCENE_CLIPS: readonly HGRPClipTag[] = ['cutscene'];

// One prop the character always carries (its display data's decoItemData / staticWeaponData),
// grafted into the character's glb by the converter
export interface HGRPMount {
  name: string;
  kind: HGRPAttachmentLayout['mounts'][number]['kind'];
  // Node path of its prefab root below the scene root
  path: string;
  hideCurve: string | null;
  hideHash: number | null;
  // Mesh instances of the mount itself (a mount nested in it owns its own), as
  // MeshRenderComponent addresses them
  instances: readonly number[];
  // Index of the mount this one is mounted in (lizhiyan's funnels sit in her decos), in
  // HGRPCharacter.mounts; a hidden host hides what it carries
  host?: number;
}

// The character's weapon slot: its sockets, filled with one weapon of the slot's type
export interface HGRPWeaponSlot {
  type: string;
  defaultId: string;
  signatureId: string | undefined;
  hideCurve: string;
  hideHash: number;
  sockets: readonly {
    // The carrying node, as an index into the character model's nodes
    node: number;
    local: Float32Array;
    // The mount whose prefab holds the socket (typhoea's bow), in HGRPCharacter.mounts
    host?: number;
    // The world's idle / fight mounts of this copy (attachments.json), resolved on equip
    mount?: NonNullable<HGRPAttachmentLayout['weapon']>['sockets'][number]['mount'];
    scale: number;
  }[];
  // Whether the world shows the weapon outside a fight and in one; absent without battle data
  show?: { idle: boolean; fight: boolean };
  // What the skills' timelines say of its visibility (CharWeaponVisibleAction on the equipped
  // weapon), by skill; empty until the skills are attached
  castVisibility: ReadonlyMap<string, readonly CastVisibility[]>;
  // The weapon mounted now, and the entities that draw it, one per socket
  id: string | undefined;
  // Whether the weapon shows its max-refinement variant, where it has one
  refined: boolean;
  entities: Entity[];
  // The effect entities the weapon carries, per socket (weaponEffects.ts)
  effects: string[][];
}

export interface HGRPCharacterProps {
  assetId: string;
  label: string;
  source: HGRPCharacterSource;
  maxPotential: boolean;
}

/** The clips cloth is switched apart for: a character's own, and those borrowed from elsewhere. */
export type HGRPClothClips = 'own' | 'borrowed';
type HGRPClothOverrides = Partial<Record<HGRPClothClips, boolean>>;

/**
 * A character of the asset set as its prefabs build it: who it is (assetId, label, source),
 * what the user chose for it (weaponVisible, maxPotential, its body type and physique), and what loading it built (the
 * rest), which the prefabs fill in as they load. reset() takes that last group back to before
 * loadHGRPCharacterModel, so a character reloads from scratch. Whoever shows it on a stage
 * extends it with where it stands.
 */
export class HGRPCharacter {
  readonly assetId: string;
  // The character folder (`laevat`): the id URLs, logs and the asset set use
  readonly label: string;
  readonly source: HGRPCharacterSource;
  // Whether the weapon mounts are drawn, as far as the user is concerned: a clip's WeaponHide
  // parameter hides them on top of this (ParameterToggleComponent), per clip; the photo mode's own rule has no counterpart here.
  weaponVisible = true;
  // Whether the bone cloth simulates under the character's own clips, which carry their
  // secondary motion baked, and under a clip borrowed from another character or a motion file
  // (applyHGRPClipCloth): what the user set for every character, `clothByDefault` where they have
  // not, and over both what they set for this one (hgrpClothOn)
  ownClipCloth: boolean | undefined = undefined;
  borrowedClipCloth: boolean | undefined = undefined;
  clothByDefault = false;
  clothOverrides: HGRPClothOverrides = {};
  // Max potential unlocked: the CharacterNPR_VFX layer and the potential effects
  // are on
  maxPotential: boolean;
  // The body type it moves with (its battle data's, or the one chosen for it); undefined until
  // known
  bodyType: string | undefined = undefined;
  // The fields of its physique and its gain the user set (hgrpPhysique, hgrpGain), over its own
  physiqueOverrides: Partial<HGRPPhysique> = {};
  gainOverrides: Partial<HGRPGain> = {};
  // Undefined until the character is loaded (assets fetched, entity created)
  entity: Entity | undefined = undefined;
  // The props mounted on the character; known once the model is loaded
  mounts: readonly HGRPMount[] = [];
  // Known once the model is loaded; absent for a character without a weapon
  weapon: HGRPWeaponSlot | undefined = undefined;
  // The display config's effects (displayEffects.ts); known once the model is loaded
  displayEffects: HGRPCharacterDisplayEffects | undefined = undefined;
  // The entities the world weapons stand as (worldWeapons.ts), while the skills are attached
  worldWeapons: Entity[] = [];
  // The wardrobe that fits it with what it wears (dress.ts); undefined for a character the set
  // has none for
  wardrobe: HGRPWardrobe | undefined = undefined;
  // The rig's head joint by node name (the preset's); known once the model is loaded
  headJoint: string | undefined = undefined;
  // The model's bind-pose bounds, its mounted weapons and props left out; known once the model
  // is loaded
  bounds: ModelBounds | undefined = undefined;
  // The model-space point that stands on the ground: the bounds' centre x/z at the height of
  // the model's origin, which its clips pose the body from
  anchor: readonly [number, number, number] = [0, 0, 0];
  // Lights its rig holds
  lights = 0;
  // Its skills, resolved the first time something asks (hgrpCharacterSkills); their effects
  // load per skill (loadHGRPSkillEffects)
  skills: Promise<HGRPSkillVfx | undefined> | undefined = undefined;
  // What it sounds with, read the first time something asks (hgrpCharacterSounds)
  sounds: Promise<HGRPCharacterSounds | undefined> | undefined = undefined;
  // The load under way, shared by every caller that asks while it runs; undefined once it
  // settles (the entity then says whether it succeeded). The load sets and clears it itself.
  loading: Promise<void> | undefined = undefined;
  loadProgress: HGRPLoadProgress | undefined = undefined;

  constructor(props: HGRPCharacterProps) {
    this.assetId = props.assetId;
    this.label = props.label;
    this.source = props.source;
    this.maxPotential = props.maxPotential;
  }

  /**
   * Forgets what loading built. The entities it names must be off the world first
   * (unloadHGRPCharacter, lifecycle.ts), or they are left there unreachable.
   */
  reset(): void {
    this.entity = undefined;
    this.mounts = [];
    this.weapon = undefined;
    this.displayEffects = undefined;
    this.worldWeapons = [];
    this.wardrobe = undefined;
    this.headJoint = undefined;
    this.bounds = undefined;
    this.anchor = [0, 0, 0];
    this.lights = 0;
    this.skills = undefined;
    this.sounds = undefined;
  }
}

/** Whether the character's bone cloth is on under its own clips, or under borrowed ones. */
export function hgrpClothOn(character: HGRPCharacter, clips: HGRPClothClips): boolean {
  return character.clothOverrides[clips] ?? hgrpClothInherited(character, clips);
}

/** The same where the user set nothing for this character alone. */
export function hgrpClothInherited(character: HGRPCharacter, clips: HGRPClothClips): boolean {
  const everywhere = clips === 'own' ? character.ownClipCloth : character.borrowedClipCloth;
  return everywhere ?? character.clothByDefault;
}

/** The character's registered model; undefined until it is loaded. */
export function hgrpCharacterModel(character: HGRPCharacter): GLTFModel | undefined {
  return assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
}

/**
 * A montage's clip by its name in the character's pool: its own clips go by their bare name.
 * Undefined when the pool does not hold it.
 */
export function hgrpPoolClipName(
  character: HGRPCharacter,
  clip: HGRPMontageClip,
): string | undefined {
  const qualified = `${clip.folder}/${clip.clip}`;
  const { clips } = character.source;
  if (clip.folder && clips.some((source) => source.name === qualified)) return qualified;
  if (clips.some((source) => source.own && source.name === clip.clip)) return clip.clip;
  return undefined;
}

// Whether a humanoid clip moves this character's body: it needs the Avatar and its binding
export function hasHGRPAvatar(character: HGRPCharacter): boolean {
  return Boolean(character.source.avatar && character.source.avatarBinding);
}

function createCharacterEntity(
  world: World,
  character: HGRPCharacter,
  bounds: ModelBounds,
): Entity {
  const entity = world.createEntity('object');
  entity.setLabel(character.label);

  entity.addComponent(
    world.createComponent(Mesh3DComponent, {
      descriptor: { type: 'gltf', primitiveType: 'triangle-list', assetId: character.assetId },
    }),
  );

  entity.addComponent(world.createComponent(ModelBoundsComponent, { bounds }));

  // Placed by whoever shows it once the entity carries its transform
  entity.addComponent(
    world.createComponent(Transform3DComponent, {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
    }),
  );

  // The rig is posed every render tick by SkeletalAnimationSystem. It holds its bind pose
  // until something plays on it.
  entity.addComponent(world.createComponent(SkeletonComponent, {}));
  entity.addComponent(world.createComponent(AnimGraphComponent, {}));
  // Its clips' Animator parameters (WeaponHide, the decos' hide curves), which show and hide its props
  entity.addComponent(world.createComponent(AnimCurvesComponent, {}));
  // Its clips' AnimationEvents as the playhead passes them; SetWetIntensity soaks it
  entity.addComponent(world.createComponent(AnimEventsComponent, {}));
  // The weather reaches it: rain, and the soak its clips' events call for
  entity.addComponent(world.createComponent(WeatherExposureComponent, {}));
  // A mounted item shows while its Animator parameter is below 0.1, where a clip that does not
  // drive it leaves it at the controller's default, 0. The decos and the static weapon belong to
  // the Character Info presentation, so they show only while the clip plays as a state of the
  // character's own Animator, or in a cutscene. A hidden mount hides what it carries.
  entity.addComponent(
    world.createComponent(ParameterVisibilityComponent, {
      bindings: character.mounts.map((mount) => ({
        instances: mount.instances,
        parameter: mount.hideHash,
        host: mount.host,
        // The team screen holds the weapons whatever their hide curves say, the static one as
        // the equipped one (weapon.ts): aglina's uiteam clips keep StaticWeaponHide at 1 while
        // both hands grip her staff, and the reference footage shows it held there
        shownIn: mount.kind === 'staticWeapon' ? HGRP_TEAM_CLIPS : undefined,
      })),
      hiddenFrom: 0.1,
      animatorStatesOnly: true,
      alsoIn: CUTSCENE_CLIPS,
    }),
  );
  // The face layer (FacialSystem) runs only where the model carries a face rig
  entity.addComponent(world.createComponent(FacialComponent, {}));
  // Bone cloth (ClothSystem) runs only where the model carries a cloth rig; the clips say how
  // much of it shows
  const cloth = world.createComponent(ClothComponent, {
    weightCurve: animatorHash('MagicaClothWeight'),
  });
  // Nothing picked yet: the character moves under its own animator
  cloth.enabled = hgrpClothOn(character, 'own');
  entity.addComponent(cloth);

  // No material: an HGRP primitive is drawn from the material joined onto it at load time.
  // Hidden until the load has everything it draws with ready: shown earlier, it would stand in
  // its bind pose while its clips load and then stall the frames that compile its pipelines.
  entity.addComponent(world.createComponent(MeshRenderComponent, { visible: false }));

  world.addEntity(entity);
  return entity;
}

// The mounts of attachments.json resolved onto the loaded model: a mount owns the mesh
// instances below its root down to the root of any mount nested in it.
function resolveMounts(model: GLTFModel, layout: HGRPAttachmentLayout | undefined): HGRPMount[] {
  if (!layout || !model.nodes || !model.roots) return [];
  const nodes = model.nodes;
  const paths = nodePaths(nodes, model.roots);
  const placed = layout.mounts.flatMap((mount) => {
    const root = paths.get(mount.path);
    if (root === undefined) {
      console.warn(`[hgrp] mount ${mount.name}: no node ${mount.path} in the model`);
      return [];
    }
    return [{ mount, root }];
  });
  const mountOfRoot = new Map(placed.map(({ root }, index) => [root, index]));
  const owner = new Map<number, number>();
  const hosts: (number | undefined)[] = placed.map(() => undefined);
  placed.forEach(({ root }, index) => {
    const stack = [...nodes[root].children];
    owner.set(root, index);
    while (stack.length > 0) {
      const node = stack.pop()!;
      const nested = mountOfRoot.get(node);
      if (nested !== undefined) {
        hosts[nested] = index;
        continue;
      }
      owner.set(node, index);
      stack.push(...nodes[node].children);
    }
  });
  return placed.map(({ mount }, index) => ({
    name: mount.name,
    kind: mount.kind,
    path: mount.path,
    hideCurve: mount.hideCurve,
    hideHash: mount.hideHash,
    instances: model.instances.flatMap((instance, i) =>
      owner.get(instance.node) === index ? [i] : [],
    ),
    host: hosts[index],
  }));
}

// The weapon slot of attachments.json resolved onto the loaded model; a socket inside a grafted
// prop (typhoea's bow) is carried by that prop
function resolveWeaponSlot(
  model: GLTFModel,
  layout: HGRPAttachmentLayout | undefined,
  mounts: readonly HGRPMount[],
  refined: boolean,
): HGRPWeaponSlot | undefined {
  const weapon = layout?.weapon;
  if (!weapon || !model.nodes || !model.roots) return undefined;
  const paths = nodePaths(model.nodes, model.roots);
  const sockets = weapon.sockets.flatMap(({ path, socket, mount, scale }) => {
    const node = paths.get(path);
    if (node === undefined) {
      console.warn(`[hgrp] weapon socket ${path}: not in the model`);
      return [];
    }
    // The innermost mount containing the socket
    let host: number | undefined;
    mounts.forEach((mount, index) => {
      if (
        path.startsWith(`${mount.path}/`) &&
        (host === undefined || mount.path.length > mounts[host].path.length)
      ) {
        host = index;
      }
    });
    return [{ node, local: Float32Array.from(socket), host, mount, scale: scale ?? 1 }];
  });
  return {
    type: weapon.type,
    defaultId: weapon.default,
    signatureId: weapon.signature ?? undefined,
    hideCurve: weapon.hideCurve,
    hideHash: weapon.hideHash,
    show: weapon.show,
    sockets,
    id: undefined,
    refined,
    castVisibility: new Map(),
    entities: [],
    effects: [],
  };
}

// 'setup': the model is registered; what binds to it and its entity are being built
export interface HGRPLoadProgress extends Omit<AssetLoadProgress, 'phase'> {
  phase: AssetLoadProgress['phase'] | 'setup';
}

export interface HGRPCharacterModelOptions {
  // The optional material layers the model is loaded with
  flags: HGRPCharacterFlags;
  // Whether the weapon slot starts in the max-refinement variant
  refined: boolean;
  // The light rig's screen it is lit for at once (lighting.json `states`)
  lightScreen: string;
  // Whether the garments' bone chains are woven into a net (attachSkinnedClothRig); off, the
  // chains simulate and skin as authored
  weaveCloth: boolean;
  onProgress?: (progress: HGRPLoadProgress) => void;
}

/**
 * Loads `character`'s model with what binds to it (Avatar, face rig, mounts, weapon slot) and
 * builds its entity, hidden, with its light rig, Animator, clip effects and display effects.
 * Which clip it enters with, the weapon in its hands and when it shows are the caller's.
 */
export async function loadHGRPCharacterModel(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  options: HGRPCharacterModelOptions,
): Promise<GLTFModel> {
  const { onProgress } = options;
  onProgress?.({ phase: 'download', loaded: 0, total: 0, files: 0, filesDone: 0 });
  const preset = await readJson<HGRPPreset>(character.source.preset);
  character.headJoint = preset.headJoint;
  let downloaded: AssetLoadProgress | undefined;
  await loadHGRPModel({
    model: character.source.model,
    assetId: character.assetId,
    preset,
    textures: character.source.textures,
    flags: options.flags,
    onProgress: (progress) => {
      downloaded = progress;
      onProgress?.(progress);
    },
  });
  if (downloaded) onProgress?.({ ...downloaded, phase: 'setup' });
  const model = hgrpCharacterModel(character);
  if (!model) {
    throw new Error(`[hgrp] ${character.assetId} loaded but is not in the asset registry`);
  }
  // The Avatar binds before any clip is attached: a humanoid clip's body is solved against
  // it at play time, on this character or any other with an Avatar (Unity's retargeting).
  const { avatar, avatarBinding } = character.source;
  if (avatar && avatarBinding) {
    const [avatarFile, binding] = await Promise.all([readJson(avatar), readJson(avatarBinding)]);
    attachHumanoidRig(model, avatarFile, binding);
  } else if (avatar || avatarBinding) {
    console.warn(
      `[hgrp] ${character.label}: avatar.json and avatar.binding.json must both be present; humanoid clips will not move the body`,
    );
  }
  const { facial, cloth, attachments } = character.source;
  if (facial) {
    const rig = attachFacialRig(model, await readJson(facial));
    // The library's copy of the resting emotion also carries its eye darting
    const library = await content.emotions();
    if (library?.emotions[rig.resting.name]) {
      rig.resting = hgrpFacialEmotion(library, rig, rig.resting.name);
    }
  }
  if (cloth) {
    attachSkinnedClothRig(model, await readJson<ClothJson>(cloth), { weave: options.weaveCloth });
  }
  const layout = attachments ? await readJson<HGRPAttachmentLayout>(attachments) : undefined;
  character.mounts = resolveMounts(model, layout);
  character.weapon = resolveWeaponSlot(model, layout, character.mounts, options.refined);
  // Where the character stands: its bounds' centre in x/z, so its bulk sits on its slot, and
  // in y its model origin — the height every clip poses the body from, so it is where the
  // ground is under any pose. The meshes' lowest point is not: a part shown only while a skill
  // plays reaches below the feet, and a mesh bound in a frame of its own has bounds that are
  // not in model space. Mounted weapons and props are left out of the bounds: their geometry
  // is in their own node's frame.
  const bounds = modelBounds(model, new Set(character.mounts.flatMap((m) => m.instances)));
  const { min, max } = bounds;
  const root = model.roots?.[0];
  const ground = (root === undefined ? undefined : model.nodes?.[root].translation[1]) ?? 0;
  const anchor = [(min[0] + max[0]) / 2, ground, (min[2] + max[2]) / 2] as const;
  character.bounds = bounds;
  character.anchor = anchor;
  character.entity = createCharacterEntity(world, character, bounds);
  // The rig's ground origin goes on the model's feet
  character.lights = await loadHGRPLightRig(world, character, model, {
    groundOrigin: anchor,
    screen: options.lightScreen,
  });
  await attachHGRPAnimator(world, character);
  await attachHGRPClipEffects(world, content, character, model);
  await attachHGRPDisplayEffects(world, content, character, model);
  return model;
}

/**
 * Index of `clipName` (an HGRPClipSource name) in the character's attached animations,
 * fetching and joining the clip file first when it is not attached yet. A clip's effects and
 * its props' clips load with it, so they are there from its first frame.
 */
export async function ensureHGRPClip(
  content: HGRPContent,
  character: HGRPCharacter,
  clipName: string,
): Promise<number> {
  const model = hgrpCharacterModel(character);
  if (!model) throw new Error(`[hgrp] ${character.assetId} is not loaded`);
  const source = character.source.clips.find((clip) => clip.name === clipName);
  if (!source) throw new Error(`[hgrp] ${clipName} is not in the clip pool`);
  const recruit = await readHGRPRecruitClip(content, character, model, source);
  await Promise.all([
    AssetLoader.loadGLTFClips(character.assetId, [
      { ...source, ...recruit, fit: hgrpClipFit(content, model, source) },
    ]).then(() => {
      // As it is attached, and in place: what plays it holds the clip itself
      const clip = recruit && model.animations?.find(({ name }) => name === clipName);
      if (clip && !clip.tags?.has('cutscene')) {
        Object.assign(clip, hgrpPerformedClip(clip, clipName, model.facial));
      }
    }),
    prepareHGRPClipEffects(content, character, clipName),
    loadHGRPPropClips(character, clipName),
  ]);
  const index = (model.animations ?? []).findIndex((clip) => clip.name === clipName);
  if (index < 0) throw new Error(`[hgrp] clip ${clipName} attached no animation`);
  return index;
}

/**
 * Builds every GPU resource the character draws with while it is still hidden: its meshes, its
 * weapon's, and the effects its clips, weapon and display config play — so it shows drawing
 * from its first frame, where a resource built on first use stalls the frames that compile its
 * pipelines, and the clip it enters with runs on through them.
 */
export async function preloadHGRPCharacter(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<void> {
  const entity = character.entity;
  if (!entity) return;
  const slot = character.weapon;
  const weaponEffects = (slot?.effects ?? []).flat().flatMap((id) => {
    const effectEntity = world.getEntityById(id);
    return effectEntity ? [effectEntity] : [];
  });
  await preloadEntities(
    [entity, ...(slot?.entities ?? []), ...weaponEffects],
    await hgrpDisplayEffects(content, character),
  );
}

/**
 * Unlocks or locks the character's max potential: its CharacterNPR_VFX layer
 * (HGRPCharacterFlags.maxPotential) and its potential effects.
 */
export async function setHGRPMaxPotential(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  on: boolean,
): Promise<void> {
  character.maxPotential = on;
  const model = hgrpCharacterModel(character);
  if (model) setHGRPGateEnabled(model, 'maxPotential', on);
  await setHGRPPotentialEffects(world, content, character, on);
}
