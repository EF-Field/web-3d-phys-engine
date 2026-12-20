import { readJson } from '@renderer/assets/download';
import type { HGRPAssetSet } from './assets/assetSet';
import { type HGRPWeaponSource, readHGRPWeaponLibrary } from './assets/sources';
import { HGRPEffects } from './effects';
import { HGRP_BATTLE_SCHEMA, type HGRPBattle } from './formats/battle';
import { HGRP_CHARACTER_VOLUME_SCHEMA, type HGRPCharacterVolume } from './formats/characterVolume';
import { HGRP_EMOTION_LIBRARY_SCHEMA, type HGRPEmotionLibrary } from './formats/emotions';
import { HGRP_GAMEPLAY_SETTING_NAMES, type HGRPGameplaySettings } from './formats/gameplaySettings';
import { playedHGRPSkill } from './readers/skillTimeline';
import { type HGRPEnemyLibrary, openHGRPEnemyLibrary } from './prefabs/enemies';
import { type HGRPEntityLibrary, openHGRPEntityLibrary } from './prefabs/entityModels';
import { type HGRPNpcLibrary, openHGRPNpcLibrary } from './prefabs/npcs';

const HGRP_EMOTION_LIBRARY_PATH = '_global/emotions.json';
const HGRP_CHARACTER_VOLUME_PATH = '_global/charInfoVolume.json';

/**
 * What every character loaded from one asset set shares: the set, its weapon library, its
 * effect library and the world-side data, each file read once.
 */
export interface HGRPContent {
  readonly assets: HGRPAssetSet;
  readonly weapons: readonly HGRPWeaponSource[];
  readonly effects: HGRPEffects;
  /** A battle.json with its skills' timelines as they play; undefined without a path. */
  battle(path: string | undefined): Promise<HGRPBattle | undefined>;
  /** The gameplay settings every character shares (`_global/`). */
  gameplaySettings(): Promise<HGRPGameplaySettings>;
  /** The models skill-spawned entities show (`_entities/`); undefined when the set has none. */
  entities(): Promise<HGRPEntityLibrary | undefined>;
  /** The enemies (`_enemies/`); undefined when the set has none. */
  enemies(): Promise<HGRPEnemyLibrary | undefined>;
  /** The people nobody plays (`_npcs/`); undefined when the set has none. */
  npcs(): Promise<HGRPNpcLibrary | undefined>;
  /** The emotion library the face rigs share; undefined when the set has none. */
  emotions(): Promise<HGRPEmotionLibrary | undefined>;
  /** How the character screen's picture is finished; undefined when the set has none. */
  characterVolume(): Promise<HGRPCharacterVolume | undefined>;
}

export async function openHGRPContent(assets: HGRPAssetSet): Promise<HGRPContent> {
  const weapons = await readHGRPWeaponLibrary(assets);
  const battles = new Map<string, Promise<HGRPBattle>>();
  let settings: Promise<HGRPGameplaySettings> | undefined;
  let entities: Promise<HGRPEntityLibrary | undefined> | undefined;
  let enemies: Promise<HGRPEnemyLibrary | undefined> | undefined;
  let npcs: Promise<HGRPNpcLibrary | undefined> | undefined;
  let emotions: Promise<HGRPEmotionLibrary | undefined> | undefined;
  let characterVolume: Promise<HGRPCharacterVolume | undefined> | undefined;
  return {
    assets,
    weapons,
    effects: new HGRPEffects(assets),
    battle(path) {
      if (!path) return Promise.resolve(undefined);
      let battle = battles.get(path);
      if (!battle) {
        battle = assets
          .json<HGRPBattle>(path, HGRP_BATTLE_SCHEMA, 'hgrp-cook convert --battle-only')
          .then((file) => ({
            ...file,
            skills: Object.fromEntries(
              Object.entries(file.skills).map(([id, skill]) => [id, playedHGRPSkill(skill)]),
            ),
          }));
        battle.catch(() => battles.delete(path));
        battles.set(path, battle);
      }
      return battle;
    },
    gameplaySettings() {
      settings ??= Promise.all(
        HGRP_GAMEPLAY_SETTING_NAMES.map(async (name) => {
          const file = assets.file(`_global/${name}.json`);
          if (!file) throw new Error(`[hgrp] the asset set has no _global/${name}.json`);
          return [name, await readJson(file)] as const;
        }),
      ).then((entries) => Object.fromEntries(entries) as unknown as HGRPGameplaySettings);
      settings.catch(() => (settings = undefined));
      return settings;
    },
    entities() {
      entities ??= openHGRPEntityLibrary(assets);
      entities.catch(() => (entities = undefined));
      return entities;
    },
    enemies() {
      enemies ??= openHGRPEnemyLibrary(assets);
      enemies.catch(() => (enemies = undefined));
      return enemies;
    },
    npcs() {
      npcs ??= openHGRPNpcLibrary(assets);
      npcs.catch(() => (npcs = undefined));
      return npcs;
    },
    emotions() {
      emotions ??= assets.file(HGRP_EMOTION_LIBRARY_PATH)
        ? assets.json<HGRPEmotionLibrary>(
            HGRP_EMOTION_LIBRARY_PATH,
            HGRP_EMOTION_LIBRARY_SCHEMA,
            'hgrp-cook convert --emotions-only',
          )
        : Promise.resolve(undefined);
      emotions.catch(() => (emotions = undefined));
      return emotions;
    },
    characterVolume() {
      characterVolume ??= assets.file(HGRP_CHARACTER_VOLUME_PATH)
        ? assets.json<HGRPCharacterVolume>(
            HGRP_CHARACTER_VOLUME_PATH,
            HGRP_CHARACTER_VOLUME_SCHEMA,
            'hgrp-cook convert --character-volume-only',
          )
        : Promise.resolve(undefined);
      characterVolume.catch(() => (characterVolume = undefined));
      return characterVolume;
    },
  };
}
