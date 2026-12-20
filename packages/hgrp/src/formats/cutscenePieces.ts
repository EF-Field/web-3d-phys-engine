import type { HGRPSceneMaterial } from './scene';

// _cutscenes/<id>/props.json, as hgrp-cook cutscene/pieces.mjs writes it: what the pieces of set a
// cutscene brings itself wear. A piece's glb is geometry, its materials named by their place in the
// table; the textures are shared by every cutscene's pieces.

export const HGRP_CUTSCENE_PIECES = 'props.json';
// Beside a piece drawn in the characters' materials (`props/<name>.glb`): their preset
export const HGRP_CUTSCENE_PROP_PRESET = '.preset.json';
export const HGRP_CUTSCENE_PIECES_SCHEMA = 1;

export interface HGRPCutscenePieces {
  schemaVersion: number;
  // `name` is the row's place; textures are files under _cutscenes/textures/
  materials: HGRPSceneMaterial[];
  // The rows each piece wears, by its file below the cutscene's folder
  pieces: Record<string, number[]>;
}
