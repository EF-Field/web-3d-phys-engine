// A character's effect triggers (`<actor>/vfx.json`), cooked from the export's Animator state
// machines (the AnimatorBehaviourPlayEffect behaviours on their states).
// Entering an Animator state spawns its effects; the viewer plays clips, so they are keyed by
// the character's clip names. A grafted prop's own Animator plays its clips alongside the
// character's and its states mirror the character's, so its effects are listed under the
// character clip and state it plays with. Several states can share a clip with different
// effects (`byClip[clip].length > 1`).
export interface VfxTrigger {
  effect: string;
  // The Unity transform it hangs under, as authored; null = the firing Animator's own object
  mountPoint: string | null;
  // The grafted prop (attachments.json mount name) whose Animator fires it; null = the
  // character's
  animator: string | null;
  // The glb node carrying it: its name path below the scene root, '' for the scene root
  node: string;
  // Column-major transform from that node to the effect root: the inverse of the node's FBX ->
  // glb frame change, since the effect is authored in its mount's FBX frame
  socket: number[];
  finishWhenExit: boolean;
  finishWhenTransition: boolean;
  stationary: boolean; // isStationaryPosition: spawn at the mount, then stay in world space
  // A carried root takes the mount's rotation / lossy scale only where these are set, else the
  // character's axes (shouldFollowMainObjRotation's rotation, and the Unity world's under the
  // convention that it is the character's model space) and unit scale
  followRotation: boolean;
  followScale: boolean;
  // The firing Animator object's local scale, a stationary effect's scale
  animatorScale: [number, number, number];
  screenFx: boolean;
}

export interface HGRPVfxTriggers {
  schemaVersion: 2;
  character: string;
  byClip: Record<string, { state: string; effects: VfxTrigger[] }[]>;
  // Absent from a vfx.json cooked before the display config was
  displayConfig?: HGRPVfxDisplayConfig;
  // EntityVFXRendererType of the character's own renderers by node path below the model root;
  // an unlisted renderer is Normal
  rendererTypes?: Record<string, number>;
}

// An effect the display config places outside the Animator, on a glb node as a trigger is
export interface VfxDisplayEffect {
  effect: string;
  mountPoint: string | null;
  animator: string | null;
  node: string;
  socket: number[];
  followRotation: boolean;
  followScale: boolean;
  // In the mount's frame, applied before the follow flags (a Unity TransformPoint)
  offset: [number, number, number];
}

// The character display config's effects (the asset set's CharacterDisplayData): weapon change
// and max-potential particle effects, and the weapon's appear / disappear entity render VFX
// (names only; a dissolve on the weapon's renderers, not a particle effect)
export interface HGRPVfxDisplayConfig {
  weaponChange: VfxDisplayEffect[];
  potential: VfxDisplayEffect[];
  weaponAppear: { effects: string[]; duration: number };
  weaponDisappear: { effects: string[]; duration: number };
}
