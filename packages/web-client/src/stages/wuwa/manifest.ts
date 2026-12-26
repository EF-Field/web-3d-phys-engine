import type { AssetManifest } from '@renderer/assets/set/manifest';
import type { WuwaPreset } from '@wuwa/formats/preset';
import type { WuwaClipFile } from '@wuwa/prefabs/clips';
import type { ClipBrowseRow } from '../../ui/workbench/types';
// The wuwa asset set's manifest: the cooked files under assets/wuwa by path, each with where it
// is served. Read by the page, the dev server plugin (wuwaAssets.ts) and the deploy tooling alike,
// so it holds nothing of the DOM or of Vite.
//
// It is the engine's asset manifest (@renderer/assets/set/manifest.ts) with the roster's labels:
// dev serves every file loose at its own URL; a deployment publishes them as sealed packs
// (@renderer/assets/set/pack.ts) with a sealed manifest, and the page reads both through the
// engine's asset set.

export interface WuwaAssetManifest extends AssetManifest {
  // What the roster shows of each character, copied from its preset.json, which is too large to
  // fetch for every row
  labels?: Record<string, WuwaCharacterLabel>;
}

export type WuwaCharacterLabel = Pick<WuwaPreset, 'displayName' | 'skin' | 'portraits'>;

// A character is a folder whose name does not start with `_` (those are shared), holding a model
// named after it and its passes and materials (_kb design/wuwa-assets/cooked-contract.md)
const CHARACTER_MODEL = /^([^_/][^/]*)\/\1\.glb$/;
const CHARACTER_PRESET = /^([^_/][^/]*)\/preset\.json$/;
// The character's clips: one glb each, joined onto its model by node path, and their index
const CHARACTER_CLIPS = /^([^_/][^/]*)\/clips\/(index\.json|[^/]+\.glb)$/;
// What the characters share, named by path from their preset.json: the base materials'
// defaults and the textures
const SHARED = /^(_materials\/[^/]+\.json|_textures\/.+\.(ktx2|png|hdr))$/;
// The roster's names, outfits and portraits for every model (the cook's roster.json, the HGRP
// _global/roster.json shape), read with the first screen
const ROSTER = /^roster\.json$/;
// The models a character carries (preset.json `attachments`), its own or shared, and their presets
const ATTACHMENTS = /^([^_/][^/]*\/attachments|_attachments)\/.+\.(glb|json)$/;
// The wardrobe of each body type (the garments worn on its complete body): its index, and each
// model's preset, glb and clips
const WARDROBE =
  /^_wardrobe\/[^/]+\/(index\.json|[^/]+\/(preset\.json|[^/]+\.glb|clips\/(index\.json|[^/]+\.glb)))$/;

export function isWuwaAsset(path: string): boolean {
  return (
    CHARACTER_MODEL.test(path) ||
    CHARACTER_PRESET.test(path) ||
    CHARACTER_CLIPS.test(path) ||
    SHARED.test(path) ||
    ROSTER.test(path) ||
    ATTACHMENTS.test(path) ||
    WARDROBE.test(path)
  );
}

// Each a path below the set's root
export interface WuwaCharacterEntry {
  id: string;
  model: string;
  // Its passes and materials
  preset: string;
  // Its clips/index.json; absent for a character with no clips cooked
  clips?: string;
  label: WuwaCharacterLabel;
}

/**
 * The name a character is shown by: its Chinese name, else its English one, else its id; an
 * outfit other than the default one follows it (`长离 · 桂枝宁芙`).
 */
export function wuwaCharacterName(entry: WuwaCharacterEntry): string {
  const name = entry.label.displayName;
  const shown = name?.zh ?? name?.en ?? entry.id;
  const skin = entry.label.skin?.default === false ? wuwaSkinName(entry) : undefined;
  return skin ? `${shown} · ${skin}` : shown;
}

/** The outfit's name, when the preset names one. */
export function wuwaSkinName(entry: WuwaCharacterEntry): string | undefined {
  const name = entry.label.skin?.name;
  return name?.zh ?? name?.en;
}

/** A character's clips/index.json (the HGRP clip index's shape, each row naming its file). */
export interface WuwaClipIndex {
  clips: WuwaClipRow[];
  // The clip a character stands in once loaded (its standing idle)
  defaultClip?: string;
}

export interface WuwaClipRow extends WuwaClipFile {
  // Seconds
  duration: number;
  fps: number;
  // Whether it keys the body's root joint, not only cloth, hair or the face
  drivesBody: boolean;
  // Where the clip browser files it; absent from an index cooked before the browse rows
  browse?: ClipBrowseRow;
}

export function wuwaCharacters(manifest: WuwaAssetManifest): WuwaCharacterEntry[] {
  const characters: WuwaCharacterEntry[] = [];
  for (const path of Object.keys(manifest.files)) {
    const match = CHARACTER_MODEL.exec(path);
    if (!match) continue;
    const id = match[1];
    // A model with no preset is not a character of the set: the cook writes both or neither
    const preset = `${id}/preset.json`;
    if (!(preset in manifest.files)) {
      console.warn(`[wuwa] ${id} has a model and no preset.json: re-cook it`);
      continue;
    }
    const clips = `${id}/clips/index.json`;
    characters.push({
      id,
      model: path,
      preset,
      clips: clips in manifest.files ? clips : undefined,
      label: manifest.labels?.[id] ?? {},
    });
  }
  return characters.sort((a, b) => a.id.localeCompare(b.id));
}
