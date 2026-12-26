import type { ByteSource } from '@renderer/assets/download';

// What the workbench shows of a character set, in its own words: a set's cooked rows (a clip
// index's browse rows, a roster's head cards) are of these shapes, whichever game they come from.
// The stages' modules read these types too, so the file holds no component.

/** The clip browser's categories. */
export type ClipBrowseCategory =
  | 'info'
  | 'battle'
  | 'movement'
  | 'interaction'
  | 'performance'
  | 'pose'
  | 'other'
  // Never played alone (layer inputs, camera and data clips): the clip browser leaves them out
  | 'unlisted';

/** Where the clip browser lists a clip. */
export interface ClipBrowseRow {
  category: ClipBrowseCategory;
  // A finer group within the category (the Character Info page, the kind of battle move)
  group: string;
  // What tells the clip apart in a list that already says whose it is
  label: string;
  // A second asset of a performance its folder also holds as a listed clip: the browser lists
  // that one only
  twin?: boolean;
}

/** A head card as the page draws it: the texture and the sprite's crop of it. */
export interface Portrait {
  image: ByteSource;
  texture: { width: number; height: number };
  crop: { x: number; y: number; width: number; height: number };
}
