import {
  HGRP_SCENERY,
  type HGRPSceneEntry,
  type HGRPSceneryId,
} from '../../../stages/hgrp/scenery';
import type { Messages } from './messages';

/** What the UI calls a set: a catalog set by its message, a published scene by its own name. */
export function sceneryName(
  id: HGRPSceneryId,
  scenes: readonly HGRPSceneEntry[],
  sets: Messages['scene']['sets'],
): string {
  const published = scenes.find((scene) => scene.id === id);
  return published?.name ?? (sets as Readonly<Record<string, string>>)[id] ?? id;
}

/** Every set that can be picked, none first. */
export function sceneryOptions(
  scenes: readonly HGRPSceneEntry[],
  sets: Messages['scene']['sets'],
): { id: HGRPSceneryId | 'none'; label: string }[] {
  return [
    { id: 'none', label: sets.none },
    ...[...HGRP_SCENERY, ...scenes].map(({ id }) => ({ id, label: sceneryName(id, scenes, sets) })),
  ];
}
