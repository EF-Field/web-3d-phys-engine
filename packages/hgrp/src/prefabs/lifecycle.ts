import type { World } from '@ecs/core/ecs/World';
import { meterDownloads } from '@renderer/assets/download';
import type { HGRPContent } from '../content';
import {
  ensureHGRPClip,
  type HGRPCharacter,
  type HGRPCharacterModelOptions,
  hgrpCharacterModel,
  loadHGRPCharacterModel,
  preloadHGRPCharacter,
} from './character';
import { hgrpEntranceClips } from './animator';
import { attachHGRPSounds } from './sounds';
import { openHGRPWardrobe } from './dress';
import { equipHGRPWeapon } from './weapon';

export interface HGRPCharacterLoadOptions extends Omit<HGRPCharacterModelOptions, 'onProgress'> {
  // The clip it enters with instead of its Animator entrance (hgrpEntranceClips)
  clip?: string;
  // Called whenever character.loadProgress changes, its clearing at the end included
  onProgress?: () => void;
}

/**
 * Loads `character` and builds everything it draws with, hidden: its model and entity
 * (loadHGRPCharacterModel), the clips it enters with (`options.clip`, else its Animator
 * entrance and the states it runs on into), its signature weapon (else its default)
 * in hand, and every GPU resource of those (preloadHGRPCharacter). When it shows and what it
 * plays are the caller's.
 *
 * Concurrent loads of one character share one run, or the second would register the asset
 * twice. A failed load unloads what it built, so the next load starts afresh.
 */
export function loadHGRPCharacter(
  world: World,
  content: HGRPContent,
  character: HGRPCharacter,
  options: HGRPCharacterLoadOptions,
): Promise<void> {
  if (character.loading) return character.loading;
  const progress = (value: HGRPCharacter['loadProgress']) => {
    character.loadProgress = value;
    options.onProgress?.();
  };
  // Every step of the load downloads (clips, the weapon, effects), so the figure is the
  // network's and the phase says whether anything is still on its way
  const report = () => {
    const downloads = meter.progress();
    const waiting = meter.active > 0 || downloads.files === 0;
    const registered = hgrpCharacterModel(character) !== undefined;
    progress({ ...downloads, phase: waiting ? 'download' : registered ? 'setup' : 'processing' });
  };
  const meter = meterDownloads(report);
  report();
  const load = (async () => {
    const model = await loadHGRPCharacterModel(world, content, character, {
      ...options,
      onProgress: report,
    });
    character.bodyType ??= (await content.battle(character.source.battlePath))?.clipSet;
    // The entrance is read off the Animator, which the model load attached
    const clips = options.clip !== undefined ? [options.clip] : hgrpEntranceClips(character);
    await Promise.all(clips.map((clip) => ensureHGRPClip(content, character, clip)));
    const slot = character.weapon;
    if (slot) {
      const first = slot.signatureId ?? slot.defaultId;
      if (content.weapons.some((candidate) => candidate.id === first)) {
        await equipHGRPWeapon(world, content, character, first, options.flags);
      } else {
        console.warn(`[hgrp] ${character.label}: weapon ${first} is not in the library`);
      }
    }
    await preloadHGRPCharacter(world, content, character);
    character.wardrobe = await openHGRPWardrobe(world, content, character);
    // Nothing waits for it to be heard
    void attachHGRPSounds(world, content, character);

    const own = character.source.clips.filter((clip) => clip.own);
    console.log(
      `[hgrp] ${character.label}: ${own.length} own clips, ${character.source.clips.length} in the pool` +
        (clips.length > 0 ? `, entering with ${clips.join(' -> ')}` : ', bind pose') +
        (model.humanoid ? `, Avatar ${model.humanoid.rig.name}` : '') +
        (character.mounts.length > 0
          ? `, mounts ${character.mounts.map((mount) => mount.name).join(', ')}`
          : ''),
    );
  })()
    .catch((error: unknown) => {
      unloadHGRPCharacter(world, character);
      throw error;
    })
    .finally(() => {
      meter.close();
      character.loading = undefined;
      progress(undefined);
    });
  character.loading = load;
  return load;
}

/**
 * Takes `character` off the world, back to its state before it was loaded. Removing its entity
 * removes everything carried on or drawn with it (World.removeEntity): weapons, props, lights,
 * mode models, world weapons, effects. Its models and textures are released with their last
 * user, and their GPU copies with them. A load in flight is not cut short: wait for
 * `character.loading` first.
 */
export function unloadHGRPCharacter(world: World, character: HGRPCharacter): void {
  if (character.entity) world.removeEntity(character.entity);
  character.reset();
}
