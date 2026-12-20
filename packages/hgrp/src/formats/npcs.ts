// The people nobody plays (`_npcs/index.json`, hgrp-cook convert convertNpcLibrary): models alone,
// what they do being a cutscene's
export const HGRP_NPC_LIBRARY_SCHEMA_VERSION = 1;

export interface HGRPNpcRow {
  // Paths below `_npcs/`
  model: string;
  preset: string;
}

export interface HGRPNpcLibraryFile {
  schemaVersion: number;
  npcs: Record<string, HGRPNpcRow>;
}
