// The enemies (`_enemies/index.json`, hgrp-cook convert convertEnemyLibrary): each a model with the
// clips it goes about with
export const HGRP_ENEMY_LIBRARY_SCHEMA_VERSION = 3;

/** A loop in place, and the speed whoever moves the enemy moves it at with it: m/s as drawn. */
export interface HGRPEnemyGait {
  clip: string;
  speed: number;
}

export interface HGRPEnemyRow {
  name: { cn: string; en: string };
  // Paths below `_enemies/`
  model: string;
  preset: string;
  // One with humanoid clips: the Avatar their body is solved against and its binding to the model
  avatar?: string;
  avatarBinding?: string;
  // A loop in place
  stand: string;
  // Without either it never leaves its place
  walk?: HGRPEnemyGait;
  run?: HGRPEnemyGait;
  // Moves it does once, between walks; a clip's own motion takes the body along
  acts: string[];
  // The same under a blow, by level, the lightest first, each with one to choose from or more
  flinches: string[][];
  // What the model is drawn at
  scale: number;
  // Metres as drawn, with what it holds
  height: number;
  // Metres, before the scale
  capsule: { radius: number; height: number };
}

export interface HGRPEnemyLibraryFile {
  schemaVersion: typeof HGRP_ENEMY_LIBRARY_SCHEMA_VERSION;
  enemies: Record<string, HGRPEnemyRow>;
}
