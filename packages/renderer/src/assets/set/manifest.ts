// An asset set is published apart from the app bundle and discovered at runtime from a manifest,
// so an unchanged file keeps its URL (and every cache of it) across app builds. A set's own
// manifest adds what it inlines for its first screen. This module is imported by both the
// browser and Node (dev server plugins, deploy tooling), so it must stay free of DOM and Vite APIs.

/**
 * Where a file of the set is served: its own URL, resolved against the manifest's, or a member
 * of a pack (pack.ts) — the pack's index in `packs`, the member's byte range in the pack's
 * unsealed payload, and the file's content id, the same for every copy of the file in any pack.
 * `copies` are the other packs holding it, each followed by its offset there: a file several
 * readers share is in the packs of each (AssetManifest.readers).
 */
export type FileLocation =
  | string
  | readonly [pack: number, offset: number, length: number, id: string, copies?: readonly number[]];

export interface AssetManifest {
  // Asset path under the set's root (`laevat/textures/T_x.png`) -> where it is served
  files: Record<string, FileLocation>;
  // The packs members are read from, as URLs resolved against the manifest's
  packs?: readonly string[];
  // What fetching each takes: each of `packs`, or for a set of loose files each of `files`, in their
  // order
  bytes?: readonly number[];
  // Who reads the shared libraries (a character folder, a library's model folder) -> the packs
  // holding its own copies of their files, as indices into `packs`
  readers?: Readonly<Record<string, readonly number[]>>;
}
