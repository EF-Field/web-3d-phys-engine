// A clip folder's clips/index.json rows, as hgrp-cook convert writes them: what the engine
// knows about a clip before fetching it, and what the clip is for. A clip's name is its
// identity in the set and nothing more: no code reads meaning off it.
import type {
  JumpKind,
  LocomotionFoot,
  LocomotionGait,
  SlowGait,
} from '@animation/locomotion/graph';

/**
 * The slot a clip of a body-type set (`_common/<bodyType>`) fills in the locomotion graph
 * (readers/locomotion.ts). A start's and a turn's number is the turn it is animated for, in
 * degrees, positive to the left; a footed clip's foot is the leg it holds up through a flight,
 * plants to stop, steps off to slow down, or turns about. A slowdown's gait is the one it slows
 * from into the next slower. A lean's side is the one its cycle leans toward.
 */
export type HGRPLocomotionSlot =
  | 'stand'
  | `cycle.${LocomotionGait}`
  | `lean.${LocomotionGait}.${LocomotionFoot}`
  | `strafe.${'left' | 'right' | 'back'}`
  | `start.${LocomotionGait}.${number}`
  | `turn.${number}`
  | `pivot.${'walk' | 'sprint'}.${LocomotionFoot}`
  | `stop.${LocomotionGait}.${LocomotionFoot}`
  | `slow.${SlowGait}.${LocomotionFoot}`
  | `takeoff.${JumpKind}.${LocomotionFoot}`
  | `land.${JumpKind}.${LocomotionFoot}`
  | `fall.${LocomotionFoot}`
  | `dodge.${'forward' | 'back'}`
  | `dash.${LocomotionFoot}`;

/** The role a clip plays in the engine's gameplay. */
export type HGRPClipUse =
  | { kind: 'locomotion'; slot: HGRPLocomotionSlot }
  // A segment of the character's normal attack, by its place in the combo
  | { kind: 'attack'; order: number }
  // The character's skill; a skill animated in parts has one per part, the first standing for it
  | { kind: 'skill'; order: number }
  // An additive body layer over the body type's locomotion, by the gait it adds to
  | { kind: 'personality'; gait: 'idle' | LocomotionGait };

/**
 * The clip families systems switch on, carried onto the clip itself (AnimationClip.tags):
 * `battle`, the fight state's clips; `world`, the open world's outside a fight (movement,
 * interaction, performance); `team`, the formation screen's. A clip attached for a cutscene
 * (prefabs/cutscene.ts) is `cutscene`.
 */
export type HGRPClipTag = 'battle' | 'world' | 'team' | 'cutscene';

export type HGRPClipCategory =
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
export interface HGRPClipBrowse {
  category: HGRPClipCategory;
  // A finer group within the category (the Character Info page, the kind of battle move)
  group: string;
  // What tells the clip apart in a list that already says whose it is
  label: string;
  // A second asset of a performance its folder also holds as a Character Info clip, the one
  // its props and effects go with: the browser lists that one only
  twin?: boolean;
}

export interface HGRPClipIndexRow {
  name: string;
  // Seconds
  duration: number;
  // Whether it keys the body's root joint: an overlay that only moves cloth or hair is never
  // the clip a character starts with
  drivesBody: boolean;
  // The body rides as muscle curves, solved against the playing character's Avatar
  humanoid?: boolean;
  use?: HGRPClipUse;
  tags?: readonly HGRPClipTag[];
  browse: HGRPClipBrowse;
}

export interface HGRPClipIndex {
  clips: HGRPClipIndexRow[];
}
