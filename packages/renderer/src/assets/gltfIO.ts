import type { PlatformIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer/meshopt_decoder.module.js';

/**
 * Register what this engine reads glTF with on an IO (WebIO in the app, NodeIO in tests):
 * every extension gltf-transform knows, and the meshopt decoder — the HGRP clips ship
 * EXT_meshopt_compression (hgrp-cook clip-io), decoded here once at load into the
 * arrays the samplers read every frame.
 */
export async function withGLTFCodecs<T extends PlatformIO>(io: T): Promise<T> {
  await MeshoptDecoder.ready;
  io.registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
  return io;
}
