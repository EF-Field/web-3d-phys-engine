// The asset service a pool worker runs (workers/serve): the CPU-heavy part of loading an asset —
// decoding a glTF document and converting it to the engine's arrays, transcoding a KTX2 file,
// decoding an image — off the main thread. Results come back by transfer, so the main thread
// only registers them.

import { WebIO } from '@gltf-transform/core';
import { transfer } from 'comlink';
import { shardPattern } from '../../geometry/shards/pattern';
import { clipDocumentSkeleton, convertGLTFClipDocument } from '../gltfAnimations';
import { applyGLTFDocumentEdits } from '../gltfEdits';
import { decodeImage } from '../image/decode';
import { withGLTFCodecs } from '../gltfIO';
import { parseGLTFDocument } from '../gltfParse';
import { generateMissingTangents } from '../gltfTangents';
import {
  type BasisModule,
  decodeKTX2File,
  instantiateBasis,
  transcodeKTX2File,
} from '../ktx2/basis';
import { isKTX2 } from '../ktx2/file';
import type { AssetJobKind, AssetJobs } from './protocol';
import { transferablesOf } from './transfer';

// Texels across a texture a shard's colour is averaged from: a shard shows one colour
const SHARD_TEXELS = 256;

/** One worker's asset service: its glTF reader and KTX2 transcoder, made when first needed. */
export function createAssetService() {
  let basis: Promise<BasisModule> | undefined;
  let io: Promise<WebIO> | undefined;

  const transcoder = () => {
    if (!basis) throw new Error('KTX2 transcoder not initialized');
    return basis;
  };

  const gltfIO = () => (io ??= withGLTFCodecs(new WebIO()));

  const jobs: {
    [K in AssetJobKind]: (input: AssetJobs[K]['input']) => Promise<AssetJobs[K]['output']>;
  } = {
    image({ bytes }) {
      return decodeImage(new Uint8Array(bytes));
    },
    async ktx2({ bytes, target }) {
      return transcodeKTX2File(await transcoder(), bytes, target);
    },
    async gltf({ source, edits, posed }) {
      const reader = await gltfIO();
      const doc =
        'url' in source
          ? await reader.read(source.url)
          : await reader.readBinary(new Uint8Array(source.bytes));
      if (edits) applyGLTFDocumentEdits(doc, edits);
      await generateMissingTangents(doc);
      return parseGLTFDocument(doc, posed);
    },
    async clip({ bytes, modelPaths, withSkeleton }) {
      const doc = await (await gltfIO()).readBinary(new Uint8Array(bytes));
      return {
        ...convertGLTFClipDocument(doc, modelPaths),
        skeleton: withSkeleton ? clipDocumentSkeleton(doc) : undefined,
      };
    },
    async shards({ meshes, textures, cut }) {
      const texels = await Promise.all(
        textures.map(async (texture) => {
          if (!(texture instanceof ArrayBuffer)) return texture;
          return isKTX2(new Uint8Array(texture))
            ? decodeKTX2File(await transcoder(), texture, SHARD_TEXELS)
            : decodeImage(new Uint8Array(texture));
        }),
      );
      return shardPattern(meshes, texels, cut);
    },
  };

  return {
    // The KTX2 transcoder's script and wasm, sent once a KTX2 file is first met on this worker
    initBasis(script: string, wasm: ArrayBuffer): Promise<void> {
      basis = instantiateBasis(script, wasm);
      return basis.then(() => undefined);
    },
    async run<K extends AssetJobKind>(
      kind: K,
      input: AssetJobs[K]['input'],
    ): Promise<AssetJobs[K]['output']> {
      const output = await jobs[kind](input);
      return transfer(output, transferablesOf(output));
    },
  };
}

export type AssetService = ReturnType<typeof createAssetService>;
