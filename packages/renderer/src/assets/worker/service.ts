// The asset service a pool worker runs (workers/serve): the CPU-heavy part of loading an asset —
// decoding a glTF document and converting it to the engine's arrays, transcoding a KTX2 file,
// decoding an image — off the main thread. Results come back by transfer, so the main thread
// only registers them.

import { WebIO } from '@gltf-transform/core';
import { transfer } from 'comlink';
import { convertGLTFClipDocument } from '../gltfAnimations';
import { applyGLTFDocumentEdits } from '../gltfEdits';
import { decodeImage } from '../image/decode';
import { withGLTFCodecs } from '../gltfIO';
import { parseGLTFDocument } from '../gltfParse';
import { generateMissingTangents } from '../gltfTangents';
import { instantiateBasis, transcodeKTX2File, type BasisModule } from '../ktx2/basis';
import type { AssetJobKind, AssetJobs } from './protocol';
import { transferablesOf } from './transfer';

/** One worker's asset service: its glTF reader and KTX2 transcoder, made when first needed. */
export function createAssetService() {
  let basis: Promise<BasisModule> | undefined;
  let io: Promise<WebIO> | undefined;

  const gltfIO = () => (io ??= withGLTFCodecs(new WebIO()));

  const jobs: {
    [K in AssetJobKind]: (input: AssetJobs[K]['input']) => Promise<AssetJobs[K]['output']>;
  } = {
    image({ bytes }) {
      return decodeImage(new Uint8Array(bytes));
    },
    async ktx2({ bytes, target }) {
      if (!basis) throw new Error('KTX2 transcoder not initialized');
      return transcodeKTX2File(await basis, bytes, target);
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
    async clip({ bytes, modelPaths }) {
      const doc = await (await gltfIO()).readBinary(new Uint8Array(bytes));
      return convertGLTFClipDocument(doc, modelPaths);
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
