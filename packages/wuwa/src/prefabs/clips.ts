import { restPoseReference } from '@animation/clip/additive';
import { clipCloses } from '@animation/clip/closure';
import type { AnimationClip } from '@animation/clip/types';
import type { AnimGraphDef } from '@animation/graph/graph';
import type { AnimClipSource } from '@animation/graph/program';
import { singleClipGraph } from '@animation/graph/singleClip';
import type { ByteSource } from '@renderer/assets/download';
import type { GLTFModel } from '@renderer/assets/GltfModel';
import { AssetLoader } from '@renderer/webGPU/core/AssetLoader';

/** A row of a character's clips/index.json, as far as playing it goes (kb cooked-contract §6). */
export interface WuwaClipFile {
  name: string;
  // Beside the index
  file: string;
  // The UE package it was cooked from (`Client/Content/…/AM_Attack01.uasset`)
  source?: string;
  // Seconds
  duration?: number;
  fps?: number;
  // The ribbon clips played on top of it: additives on the reference pose that key the
  // secondary bones (hair, skirt, ribbons) the body clip leaves at rest
  ribbons?: readonly string[];
  // Where the clip holds the skeleton's root bone (UE bForceRootLock / root motion, with its
  // RootMotionRootLock); absent: the root plays as keyed
  rootLock?: string;
  // Where the clip browser files it
  browse?: { category: string };
}

/**
 * Attaches `clip` and its ribbon clips to the character's model, `index` the path of its
 * clips/index.json in the asset set, `rows` that index's rows and `file` the set's files by path.
 */
export async function loadWuwaClip(options: {
  assetId: string;
  rows: readonly WuwaClipFile[];
  clip: string;
  index: string;
  file: (path: string) => ByteSource | undefined;
}): Promise<void> {
  const { assetId, rows, clip, index, file } = options;
  const ribbons = ribbonsOf(rows, clip);
  await attachWuwaClips({ assetId, rows: [rowOf(rows, clip), ...ribbons], index, file });
  const model = AssetLoader.getAssetData<'gltf'>(assetId);
  for (const { name } of ribbons) {
    const loaded = model?.animations?.find((candidate) => candidate.name === name);
    // A ribbon clip is the export's bake of an additive onto the reference pose
    if (loaded) loaded.additiveReference ??= restPoseReference(model!.nodes!, loaded);
  }
}

/** Attaches the clips of `rows` to a model, `index` the path of the clips/index.json listing them. */
export async function attachWuwaClips(options: {
  assetId: string;
  rows: readonly WuwaClipFile[];
  index: string;
  file: (path: string) => ByteSource | undefined;
}): Promise<void> {
  const { assetId, rows, index, file: setFile } = options;
  if (rows.length === 0) return;
  // A row's file is beside the index
  const folder = index.slice(0, index.lastIndexOf('/') + 1);
  await AssetLoader.loadGLTFClips(
    assetId,
    rows.map(({ name, file }) => {
      const source = setFile(folder + file);
      if (!source) throw new Error(`[wuwa] clip ${folder + file} is not in the asset manifest`);
      return { name, source, own: true };
    }),
  );
  const model = AssetLoader.getAssetData<'gltf'>(assetId);
  if (!model?.nodes) throw new Error(`[wuwa] ${assetId}: the model carries no node hierarchy`);
  for (const row of rows) {
    const loaded = model.animations?.find((candidate) => candidate.name === row.name);
    if (!loaded) throw new Error(`[wuwa] ${assetId}: clip "${row.name}" did not attach`);
    // What a clip's props are placed by (SocketComponent.byClip)
    loaded.tags = new Set([row.name]);
    if (row.rootLock !== undefined) lockRoot(model, loaded, row.rootLock);
  }
}

/**
 * What playing `clip` plays: the clip, its ribbon clips added over it on the same clock. Looped,
 * a clip that ends in the pose it starts in runs on; any other (an action, a panel's start or end)
 * is played again from its start with the pose it ended in decaying into it, its ribbon clips
 * starting over with it whatever their own length. `clips` finds the attached clips
 * (loadWuwaClip).
 */
export function wuwaClipGraph(
  rows: readonly WuwaClipFile[],
  clip: string,
  loop: boolean,
  clips: AnimClipSource,
): AnimGraphDef {
  const ribbons = ribbonsOf(rows, clip);
  const body = clips(clip);
  const replays = loop && body !== undefined && !clipCloses(body);
  return {
    ...singleClipGraph(clip, {
      loop,
      replay: replays ? { blend: REPLAY_BLEND, inertial: true } : undefined,
    }),
    layers: ribbons.map(({ name }) => {
      const length = clips(name)?.duration ?? 0;
      // A ribbon clip starts over with its body, whatever its own length
      const replay =
        replays && length > 0
          ? { blend: 0, inertial: false, lengths: body.duration / length }
          : undefined;
      return {
        name,
        blending: 'additive' as const,
        root: singleClipGraph(name, { loop, replay }).root,
      };
    }),
  };
}

// Seconds the pose a clip ended in takes to decay into its start: the root's, it inertializes the
// whole pose, the layers included
const REPLAY_BLEND = 0.25;

function rowOf(rows: readonly WuwaClipFile[], clip: string): WuwaClipFile {
  const row = rows.find((candidate) => candidate.name === clip);
  if (!row) throw new Error(`[wuwa] no clip "${clip}" in the index`);
  return row;
}

function ribbonsOf(rows: readonly WuwaClipFile[], clip: string): WuwaClipFile[] {
  return (rowOf(rows, clip).ribbons ?? []).map((name) => rowOf(rows, name));
}

// UE samples a root-locked sequence with its root bone (bone 0, the skin's first joint) at the
// lock pose; at the reference pose, a clip without the root's channels
function lockRoot(model: GLTFModel, clip: AnimationClip, lock: string): void {
  if (lock !== 'RefPose') {
    throw new Error(`[wuwa] clip "${clip.name}": root lock ${lock} is not played`);
  }
  const root = model.skins?.[0]?.joints[0];
  if (root === undefined) throw new Error(`[wuwa] clip "${clip.name}": the model has no skin`);
  clip.channels = clip.channels.filter((channel) => channel.node !== root);
}
