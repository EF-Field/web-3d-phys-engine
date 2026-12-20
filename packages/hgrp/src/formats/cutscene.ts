// The cutscenes a set holds (hgrp-cook cutscene): `_cutscenes/index.json` lists them, each one's
// `cutscene.json` is an engine Cutscene (@animation/cutscene/types), and a source its timeline
// names is one of:
//   body    a clip of the actor's pool by name, or `clips/<name>.glb`
//   camera  `cameras/<name>.json` (readers/cameraTrack.ts)
//   face    `emotion:<name>`, of the emotion library
//   sound   `audio/<name>.ogg`
//   light   a light of `lights.json`, by its name (HGRPSceneLight, formats/scene.ts)
// A file is one of the cutscene's own folder. An `effect` actor's asset and an actor's looks are
// effects of the library (`_vfx/`), and what carries an actor is a node of the host by its path.

export const HGRP_CUTSCENE_ROOT = '_cutscenes';
export const HGRP_CUTSCENE_INDEX = `${HGRP_CUTSCENE_ROOT}/index.json`;
export const HGRP_CUTSCENE_INDEX_SCHEMA = 1;

export interface HGRPCutsceneIndex {
  schemaVersion: typeof HGRP_CUTSCENE_INDEX_SCHEMA;
  cutscenes: HGRPCutsceneRow[];
}

export interface HGRPCutsceneRow {
  id: string;
  name: string;
  // What the game numbers it by, which tells a mission's scenes apart
  code?: string;
  // `gacha`, a character's recruit performance; `story`, anything else
  kind: 'gacha' | 'story';
  // The story's chapter it belongs to; `order` is the chapter's place among them all
  chapter?: { id: string; order: number; name: { cn: string; en: string } };
  // Its place in the chapter, where it is known
  orderInChapter?: number;
  // The mission it plays in
  mission?: { id: string; name: { cn: string; en: string } };
  // Whose version of a scene made twice it is, for a female or a male protagonist
  protagonist?: 'f' | 'm';
  // Where its own frame stands in the level it belongs to, unturned; metres, the engine's frame
  level?: { id: string; position: [number, number, number] };
  // Seconds
  duration: number;
  // The assets that play it
  actors: string[];
  // Its cutscene.json, below `_cutscenes/`
  file: string;
}

/** The path in the set of a file a cutscene's timeline names. */
export function hgrpCutsceneFile(id: string, source: string): string {
  return `${HGRP_CUTSCENE_ROOT}/${id}/${source}`;
}

/**
 * _cutscenes/<id>/sky.json, of a cutscene with suns and skies of its own: one lights it from its
 * start until the next one's, the first from 0, in the engine's frame. The levels are pre-exposed as
 * the cutscene's lamps are, and all of them are shown `exposure` times over, or as the meter has it.
 */
export interface HGRPCutsceneSky {
  skies: {
    // Seconds
    start: number;
    exposure: number;
    // Present when the picture is exposed by its meter instead, `exposure` then left aside: the
    // stops the meter is corrected by, the shares of the metered pixels left out (darkest,
    // brightest) and how fast the exposure follows it up and down, per second
    metered?: {
      compensation: number;
      ignored: [number, number];
      speedUp: number;
      speedDown: number;
    };
    // `direction` is toward it; `color` linear RGB, before intensity
    sun: {
      direction: [number, number, number];
      color: [number, number, number];
      intensity: number;
    };
    // The ambient light a white surface reflects at most, over the ways it can face
    ambient: number;
    // What it looks like, in `cubemaps`
    cubemap: number;
  }[];
  // Beside this file, laid out as HGRPSceneReflection.file
  cubemaps: { file: string; size: number; mips: number }[];
}
