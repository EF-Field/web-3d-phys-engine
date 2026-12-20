import type { HGRPModelAnimator } from './world';

// The models skill-spawned ability entities show (`_entities/index.json`, hgrp-cook convert
// convertEntityLibrary): each model once, with its own Animator, and per entity the model it
// shows. An entity the index does not list shows no model of its own.
export const HGRP_ENTITY_LIBRARY_SCHEMA_VERSION = 1;

export interface HGRPEntityModelRow {
  // Paths below `_entities/`
  model: string;
  preset: string;
  // The Avatar its humanoid clips are solved against and that Avatar's binding to the model,
  // present together on a model with such clips
  avatar?: string;
  avatarBinding?: string;
  animator: HGRPModelAnimator | null;
}

export interface HGRPEntityRow {
  // A key of `models`
  model: string;
  scale: number;
  // MountPoint enum value -> the model's node of that name
  mountPoints: { value: number; node: string }[];
}

export interface HGRPEntityLibraryFile {
  schemaVersion: typeof HGRP_ENTITY_LIBRARY_SCHEMA_VERSION;
  models: Record<string, HGRPEntityModelRow>;
  // By ability entity id (battle.json abilityEntities)
  entities: Record<string, HGRPEntityRow>;
}
