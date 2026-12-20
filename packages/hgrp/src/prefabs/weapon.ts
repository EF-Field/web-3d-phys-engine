import { readJson } from '@renderer/assets/download';
import { ParameterToggleComponent } from '@ecs/components/rendering/ParameterToggleComponent';
import type { World } from '@ecs/core/ecs/World';
import type { ClipSocket, SocketPlace } from '@ecs/components/rendering/SocketComponent';
import { createSocketedModel } from '@ecs/entities/socketedModel';
import { attachWeaponBlade, weaponBladeOf } from '@ecs/entities/weaponBlade';
import { mat4 } from 'gl-matrix';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import type { HGRPCharacterFlags } from '../render/material/descriptor';
import type { HGRPPreset } from '../formats/preset';
import { loadHGRPModel } from './model';
import { assetRegistry } from '@renderer/webGPU/core/AssetRegistry';
import { type HGRPWeaponSource, hgrpWeaponAssetId } from '../assets/sources';
import type { HGRPContent } from '../content';
import type { HGRPClipTag } from '../formats/clips';
import type { HGRPWeaponRefined } from '../formats/weapons';
import { characterMounts } from '../readers/context';
import { weaponTimelines } from '../readers/weaponTimelines';
import type { HGRPBattle } from '../formats/battle';
import type { CastVisibility } from '@ecs/components/rendering/ParameterToggleComponent';
import { type HGRPCharacter, HGRP_TEAM_CLIPS } from './character';
import { attachHGRPWeaponVfx, playHGRPWeaponChangeEffects } from './displayEffects';
import { removeHGRPWeaponEffects, spawnHGRPWeaponEffects } from './weaponEffects';
import { hgrpWorldMount } from './worldWeapons';

const FIGHT_CLIPS: readonly HGRPClipTag[] = ['battle'];
const WORLD_CLIPS: readonly HGRPClipTag[] = ['world'];
const CUTSCENE_CLIPS: readonly HGRPClipTag[] = ['cutscene'];

// The weapon types carried on the back when they are put away: the blades. A pistol's idle mount
// is a spine bone, inside the body, its display config keeping it out of sight there, and an arts
// unit has no place to rest either
const BACK_TYPES: readonly string[] = ['sword', 'claym', 'lance'];

// Per copy of the weapon, where the world carries it: on its fight MountPoint in the battle
// clips and its idle one in the open world's. The Character Info and team clips keep the
// slot's socket, the display config's: endminf holds her sword in the left hand there, in the
// right in battle and on her back in between. Where a clip puts a blade away it rests at `stow`,
// its idle mount on the back; any other weapon has no idle place and is hidden then. Empty where
// the battle data or a mount is missing.
async function worldSockets(
  content: HGRPContent,
  character: HGRPCharacter,
): Promise<{ fight?: ClipSocket; idle?: ClipSocket; stow?: SocketPlace }[]> {
  const slot = character.weapon!;
  const none = slot.sockets.map(() => ({}));
  if (!slot.sockets.some((socket) => socket.mount)) return none;
  const model = assetRegistry.getAssetDescriptor<'gltf'>(character.assetId)?.rawData as
    | GLTFModel
    | undefined;
  let mounts;
  try {
    const battle = await content.battle(character.source.battlePath);
    mounts = battle && model ? characterMounts(battle, model) : undefined;
  } catch (error) {
    console.error(`[hgrp] ${character.label}: battle.json failed to load`, error);
  }
  if (!mounts) return none;
  const onBack = BACK_TYPES.includes(slot.type) && (slot.show?.idle ?? false);
  return slot.sockets.map((socket) => {
    const at = (state: 'idle' | 'fight'): SocketPlace | undefined => {
      const target = socket.mount?.[state];
      if (!target) return undefined;
      const mount = hgrpWorldMount(mounts, target);
      if (typeof mount === 'string') {
        console.warn(`[hgrp] ${character.label}: weapon ${state} ${mount}`);
        return undefined;
      }
      const local = mat4.scale(new Float32Array(16), mount.local, [
        socket.scale,
        socket.scale,
        socket.scale,
      ]);
      return { node: mount.node, local };
    };
    const fight = at('fight');
    const idle = onBack ? at('idle') : undefined;
    return {
      fight: fight && { ...fight, tags: FIGHT_CLIPS },
      idle: idle && { ...idle, tags: WORLD_CLIPS },
      stow: idle,
    };
  });
}

/** The weapons a character's slot accepts, rarest first. */
export function hgrpWeaponsFor(content: HGRPContent, character: HGRPCharacter): HGRPWeaponSource[] {
  const type = character.weapon?.type;
  return type
    ? content.weapons
        .filter((weapon) => weapon.type === type)
        .sort((a, b) => b.rarity - a.rarity || a.name.en.localeCompare(b.name.en))
    : [];
}

// A weapon's model is loaded once per variant and shared by every character that mounts it.
// The refined variant is the same glb with its edits applied, registered as an asset of its own.
export async function loadHGRPWeapon(
  weapon: HGRPWeaponSource,
  refined: boolean,
  flags: HGRPCharacterFlags,
): Promise<void> {
  const assetId = hgrpWeaponAssetId(weapon, refined);
  if (assetRegistry.reuse(assetId)) return;
  const preset = await readJson<HGRPPreset>(weapon.preset);
  const variant =
    refined && weapon.refined ? await readJson<HGRPWeaponRefined>(weapon.refined) : undefined;
  await loadHGRPModel({
    model: weapon.modelFile,
    assetId,
    preset: variant
      ? { ...preset, materials: { ...preset.materials, ...variant.preset.materials } }
      : preset,
    textures: weapon.textures,
    flags,
    edits: variant,
  });
}

/**
 * Mounts `weaponId` (a library weapon of the slot's type) in every socket of the character's
 * weapon slot, replacing what was there, in the slot's variant. Each socket gets an entity of
 * its own, carried by the character's posed socket node (SocketComponent);
 * ParameterToggleSystem shows and hides them.
 */
export async function equipHGRPWeapon(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  weaponId: string,
  flags: HGRPCharacterFlags,
): Promise<void> {
  const slot = character.weapon;
  const host = character.entity;
  const weapon = content.weapons.find((candidate) => candidate.id === weaponId);
  if (!slot || !host) throw new Error(`[hgrp] ${character.label} has no weapon slot`);
  if (!weapon || weapon.type !== slot.type) {
    throw new Error(`[hgrp] ${weaponId} is not a ${slot.type} of the weapon library`);
  }
  const refined = slot.refined && weapon.refined !== undefined;
  await loadHGRPWeapon(weapon, refined, flags);
  const assetId = hgrpWeaponAssetId(weapon, refined);
  const model = assetRegistry.getAssetDescriptor<'gltf'>(assetId)?.rawData as GLTFModel | undefined;
  const previous = slot.id;
  const carried = await worldSockets(content, character);
  // What of it strikes the loose props, and stirs the air as it swings
  const blade = model && weaponBladeOf(model);
  removeHGRPWeaponEffects(world, slot);
  for (const entity of slot.entities) world.removeEntity(entity);
  slot.entities = slot.sockets.map((socket, i) => {
    const { fight, idle, stow } = carried[i];
    // Drawn with the character, and with the prop whose prefab holds its socket; a skinned
    // weapon (the funnels) is posed from its own skeleton, in its bind pose
    const entity = createSocketedModel(world, {
      label: `${character.label}/${weapon.id}`,
      assetId,
      host: host.id,
      node: socket.node,
      local: socket.local,
      byClip: [fight, idle].filter((entry): entry is ClipSocket => entry !== undefined),
      stow,
      visibilityPart: socket.host,
      skinned: model?.nodes !== undefined,
    });
    // The weapon follows the show / hide state machine over the clip's WeaponHide
    // (parameterToggle.ts): shown once the parameter falls to 0.01, and still drawn for the display
    // config's disappear duration after it rises, while its disappear effect plays
    // (attachHGRPWeaponVfx sets those); put away, it rests at its stow place where it has one
    // rather than vanish. Its Character Info clips (`ui_*`, 813 of 863) all carry
    // WeaponHide. A clip that does not drive it shows it as the world's WeaponComponent does:
    // in the battle clips by showWhenFight, in the open world's by showWhenIdle where the copy
    // has an idle mount (on the back); without the battle data in the battle clips only. The
    // team screen shows the weapon (the display config's showWhenIdle) whatever
    // WeaponHide its clips carry: every character's `uiteam_idle_*` holds WeaponHide at 1
    // throughout, a curve the Character Info clips share, while the hands grip as on the weapon
    // page and the user confirmed laevat holds her sword there. Inferred, not stated by the data:
    // those clips count as not driving it. No cutscene shows the weapon: it is the player's to
    // swap, and what a performance is given to hold is a prop of its own.
    entity.addComponent(
      world.createComponent(ParameterToggleComponent, {
        driver: host.id,
        parameter: slot.hideHash,
        shownAtMost: 0.01,
        ignoredIn: [...HGRP_TEAM_CLIPS, ...CUTSCENE_CLIPS],
        absentIn: CUTSCENE_CLIPS,
        shownUndrivenIn: [
          ...HGRP_TEAM_CLIPS,
          ...((slot.show?.fight ?? true) ? FIGHT_CLIPS : []),
          ...(slot.show?.idle && idle ? WORLD_CLIPS : []),
        ],
        enabled: character.weaponVisible,
        bySkill: slot.castVisibility,
      }),
    );
    if (blade) attachWeaponBlade(world, entity, host.id, blade);
    // Shown by ParameterToggleSystem once the host has a pose to place it on
    return entity;
  });
  slot.id = weapon.id;
  await attachHGRPWeaponVfx(world, content, character);
  await spawnHGRPWeaponEffects(world, content, character, weapon, refined);
  // A weapon put in the hands in place of another (a change on the weapon page); the first weapon a
  // character loads with is no change
  if (previous !== undefined && previous !== weapon.id) {
    await playHGRPWeaponChangeEffects(world, content, character);
  }
}

// The index the skills' timelines address the equipped weapon by; the world weapons are 10 on
const EQUIPPED_WEAPON_INDEX = 0;

/**
 * What the skills `skillIds` say of the equipped weapon's visibility, by skill: a weapon its
 * holder carries only while striking (mifu's) is shown by her attacks' timelines.
 */
export function hgrpWeaponCastVisibility(
  battle: HGRPBattle,
  skillIds: Iterable<string>,
): Map<string, readonly CastVisibility[]> {
  const timelines = weaponTimelines(
    battle,
    skillIds,
    EQUIPPED_WEAPON_INDEX,
    () => undefined,
    () => undefined,
  );
  const bySkill = new Map<string, readonly CastVisibility[]>();
  for (const [skill, { visibility }] of timelines) {
    if (visibility.length > 0) bySkill.set(skill, visibility);
  }
  return bySkill;
}

/** Lets the skills' timelines show and hide the character's equipped weapon as they play. */
export function setHGRPWeaponCastVisibility(
  character: HGRPCharacter,
  bySkill: ReadonlyMap<string, readonly CastVisibility[]>,
): void {
  const slot = character.weapon;
  if (!slot) return;
  slot.castVisibility = bySkill;
  for (const entity of slot.entities) {
    const toggle = entity.tryGetComponent(ParameterToggleComponent);
    if (toggle) toggle.bySkill = bySkill;
  }
}

/** Shows or hides the character's weapon as far as the user is concerned. */
export function setHGRPWeaponVisible(character: HGRPCharacter, visible: boolean): void {
  character.weaponVisible = visible;
  for (const entity of character.weapon?.entities ?? []) {
    const toggle = entity.tryGetComponent(ParameterToggleComponent);
    if (toggle) toggle.enabled = visible;
  }
}
