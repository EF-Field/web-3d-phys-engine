// The jobs the asset service (service.ts) runs for AssetWorkers (pool.ts): each one's input and
// result, the one place both sides take their types from.

import type { AnimationClip } from '@animation/clip/types';
import type { ClipSkeleton } from '@animation/retarget/branch';
import type { ShardCut, ShardMesh, ShardPattern, ShardTexture } from '../../geometry/shards/types';
import type { GLTFDocumentEdits } from '../gltfEdits';
import type { ParsedGLTFModel } from '../gltfParse';
import type { DecodedImage } from '../image/decode';
import type { CompressedTexture, CompressedTextureTarget } from '../ktx2/types';

export interface AssetJobs {
  // An image file's texels as authored (image/decode)
  image: {
    input: { bytes: ArrayBuffer };
    output: DecodedImage;
  };
  // A KTX2 file's UASTC blocks transcoded to the device's block format
  ktx2: {
    input: { bytes: ArrayBuffer; target: CompressedTextureTarget };
    output: CompressedTexture;
  };
  // A glTF document read into plain data: a binary glTF's bytes, or the URL of a .gltf whose
  // buffers and images resolve relative to it
  gltf: {
    input: {
      source: { bytes: ArrayBuffer } | { url: string };
      edits?: GLTFDocumentEdits;
      posed?: boolean;
    };
    output: ParsedGLTFModel;
  };
  // A clip file's animations, addressed to the nodes of the model it is joined onto; with
  // `withSkeleton`, the skeleton it was baked on too
  clip: {
    input: {
      bytes: ArrayBuffer;
      modelPaths: ReadonlyMap<string, number>;
      withSkeleton?: boolean;
    };
    output: { animations: AnimationClip[]; droppedChannels: number; skeleton?: ClipSkeleton };
  };
  // A model at rest cut into boxes (geometry/shards), coloured from its base
  // colour textures: files (KTX2 or an image), or their texels
  shards: {
    input: { meshes: ShardMesh[]; textures: (ArrayBuffer | ShardTexture)[]; cut: ShardCut };
    output: ShardPattern;
  };
}

export type AssetJobKind = keyof AssetJobs;
