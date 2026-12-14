import { readJson } from '@renderer/assets/download';
import type { HGRPAssetSet } from './assets/assetSet';
import { type HGRPWeaponSource, readHGRPWeaponLibrary } from './assets/sources';
import { HGRPEffects } from './effects';
import { HGRP_BATTLE_SCHEMA, type HGRPBattle, type HGRPTimelineAction } from './formats/battle';
import { HGRP_EMOTION_LIBRARY_SCHEMA, type HGRPEmotionLibrary } from './formats/emotions';
import { HGRP_GAMEPLAY_SETTING_NAMES, type HGRPGameplaySettings } from './formats/gameplaySettings';
import { playedHGRPSkill } from './readers/skillTimeline';
import { type HGRPEntityLibrary, openHGRPEntityLibrary } from './prefabs/entityModels';

const HGRP_EMOTION_LIBRARY_PATH = '_global/emotions.json';

// Schema 9 records hit frames without damage types. An empty list conveys no known element.
function prepareDamage(actions: HGRPTimelineAction[], legacy: boolean, path: string): void {
  for (const action of actions) {
    if (action.kind === 'damage') {
      if (legacy && action.types === undefined) action.types = [];
      if (!Array.isArray(action.types) || action.types.some((type) => typeof type !== 'string')) {
        throw new Error(`[hgrp] ${path} invalid damage types`);
      }
    } else if (action.kind === 'branch') {
      prepareDamage(action.then, legacy, path);
      prepareDamage(action.else, legacy, path);
    } else if (action.kind === 'listen') {
      for (const listener of action.listeners) prepareDamage(listener.actions, legacy, path);
    }
  }
}

async function readBattle(assets: HGRPAssetSet, path: string): Promise<HGRPBattle> {
  const source = assets.file(path);
  if (!source) throw new Error(`[hgrp] ${path} is not in the asset manifest`);
  const file = await readJson<Omit<HGRPBattle, 'schemaVersion'> & { schemaVersion: number }>(
    source,
  );
  if (file.schemaVersion !== HGRP_BATTLE_SCHEMA && file.schemaVersion !== 9) {
    throw new Error(
      `[hgrp] ${path} schemaVersion ${file.schemaVersion}, expected ${HGRP_BATTLE_SCHEMA} or 9 (re-run hgrp-cook convert --battle-only)`,
    );
  }
  for (const [id, skill] of Object.entries(file.skills)) {
    prepareDamage(skill.actions, file.schemaVersion === 9, path);
    file.skills[id] = playedHGRPSkill(skill);
  }
  return { ...file, schemaVersion: HGRP_BATTLE_SCHEMA };
}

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
  /** The emotion library the face rigs share; undefined when the set has none. */
  emotions(): Promise<HGRPEmotionLibrary | undefined>;
}

export async function openHGRPContent(assets: HGRPAssetSet): Promise<HGRPContent> {
  const weapons = await readHGRPWeaponLibrary(assets);
  const battles = new Map<string, Promise<HGRPBattle>>();
  let settings: Promise<HGRPGameplaySettings> | undefined;
  let entities: Promise<HGRPEntityLibrary | undefined> | undefined;
  let emotions: Promise<HGRPEmotionLibrary | undefined> | undefined;
  return {
    assets,
    weapons,
    effects: new HGRPEffects(assets),
    battle(path) {
      if (!path) return Promise.resolve(undefined);
      let battle = battles.get(path);
      if (!battle) {
        battle = readBattle(assets, path);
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
  };
}
