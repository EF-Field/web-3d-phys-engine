import { vmdCameraTrack, type VmdCameraTrack } from './camera';

/** MMD motion runs at a fixed 30 keyframes per second. */
export const VMD_FRAME_RATE = 30;

/**
 * One bone's keys, in the motion's own space (MMD: left-handed, +y up, model units). The curve
 * stored on a key shapes the segment that ends at that key.
 */
export interface VmdBoneTrack {
  frames: Float32Array; // ascending frame numbers
  translations: Float32Array; // 3 per key
  rotations: Float32Array; // 4 per key, xyzw
  // 16 per key: for each channel (x, y, z translation, then rotation) the Bézier control points
  // x1, y1, x2, y2, normalized to [0, 1]
  curves: Float32Array;
}

/** One morph's keys; a morph's weight is interpolated linearly between keys. */
export interface VmdMorphTrack {
  frames: Float32Array;
  weights: Float32Array;
}

/** One IK's on / off keys; the state holds from a key until the next. */
export interface VmdIkTrack {
  frames: Float32Array;
  enabled: Uint8Array;
}

export interface VmdMotion {
  name: string;
  bones: Map<string, VmdBoneTrack>;
  morphs: Map<string, VmdMorphTrack>;
  ik: Map<string, VmdIkTrack>;
  // The last keyed frame of any bone or morph track
  frameCount: number;
  camera?: VmdCameraTrack;
}

export const VMD_CHANNEL_X = 0;
export const VMD_CHANNEL_Y = 1;
export const VMD_CHANNEL_Z = 2;
export const VMD_CHANNEL_ROTATION = 3;

/**
 * Reads a VMD file's bone, morph, IK and camera tracks. The parser carries a Shift-JIS table of
 * 150 KB, so it is loaded with the first file read.
 */
export async function readVmd(buffer: ArrayBuffer): Promise<VmdMotion> {
  const { MMDParser } = await import('@noname0310/mmd-parser');
  const vmd = MMDParser.parseVmd(buffer, false);
  let frameCount = 0;

  const boneKeys = new Map<string, (typeof vmd.motions)[number][]>();
  for (const key of vmd.motions) {
    let keys = boneKeys.get(key.boneName);
    if (!keys) boneKeys.set(key.boneName, (keys = []));
    keys.push(key);
  }
  const bones = new Map<string, VmdBoneTrack>();
  for (const [name, all] of boneKeys) {
    const keys = lastPerFrame(all);
    const track: VmdBoneTrack = {
      frames: new Float32Array(keys.length),
      translations: new Float32Array(keys.length * 3),
      rotations: new Float32Array(keys.length * 4),
      curves: new Float32Array(keys.length * 16),
    };
    keys.forEach((key, k) => {
      track.frames[k] = key.frameNum;
      track.translations.set(key.position, k * 3);
      track.rotations.set(key.rotation, k * 4);
      readBoneCurves(key.interpolation, track.curves, k * 16);
      frameCount = Math.max(frameCount, key.frameNum);
    });
    bones.set(name, track);
  }

  const morphKeys = new Map<string, (typeof vmd.morphs)[number][]>();
  for (const key of vmd.morphs) {
    let keys = morphKeys.get(key.morphName);
    if (!keys) morphKeys.set(key.morphName, (keys = []));
    keys.push(key);
  }
  const morphs = new Map<string, VmdMorphTrack>();
  for (const [name, all] of morphKeys) {
    const keys = lastPerFrame(all);
    morphs.set(name, {
      frames: Float32Array.from(keys, (key) => key.frameNum),
      weights: Float32Array.from(keys, (key) => key.weight),
    });
    frameCount = Math.max(frameCount, keys[keys.length - 1].frameNum);
  }

  const ikKeys = new Map<string, { frameNum: number; enabled: boolean }[]>();
  for (const property of vmd.properties) {
    for (const state of property.ikStates) {
      let keys = ikKeys.get(state.name);
      if (!keys) ikKeys.set(state.name, (keys = []));
      keys.push({ frameNum: property.frameNum, enabled: state.enabled });
    }
  }
  const ik = new Map<string, VmdIkTrack>();
  for (const [name, all] of ikKeys) {
    const keys = lastPerFrame(all);
    ik.set(name, {
      frames: Float32Array.from(keys, (key) => key.frameNum),
      enabled: Uint8Array.from(keys, (key) => (key.enabled ? 1 : 0)),
    });
  }

  const camera = vmdCameraTrack(vmd.cameras ?? []);
  return { name: vmd.metadata.name, bones, morphs, ik, frameCount, camera };
}

// Keys sorted by frame; of keys sharing a frame the file's last wins
function lastPerFrame<T extends { frameNum: number }>(keys: T[]): T[] {
  const byFrame = new Map<number, T>();
  for (const key of keys) byFrame.set(key.frameNum, key);
  return [...byFrame.values()].sort((a, b) => a.frameNum - b.frameNum);
}

/**
 * A bone key's 64 interpolation bytes are four 16-byte rows, each the row above shifted left by
 * one byte. A row holds x1 of the four channels, then y1, x2, y2. Bytes 2 and 3 of the first row
 * are reused as flags by the authoring tool, so the values are read from the second row, which
 * carries all of them but the first.
 */
function readBoneCurves(bytes: ArrayLike<number>, out: Float32Array, offset: number): void {
  const value = (i: number) => (i === 0 ? bytes[0] : bytes[15 + i]) / 127;
  for (let channel = 0; channel < 4; channel++) {
    out[offset + channel * 4] = value(channel);
    out[offset + channel * 4 + 1] = value(4 + channel);
    out[offset + channel * 4 + 2] = value(8 + channel);
    out[offset + channel * 4 + 3] = value(12 + channel);
  }
}
