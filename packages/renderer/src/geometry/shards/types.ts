/** A triangle mesh to cut into shards: what of a model is drawn with one material, at rest. */
export interface ShardMesh {
  // xyz a vertex, metres, in the model's rest pose
  positions: Float32Array;
  // uv a vertex
  uvs: Float32Array;
  // The model's node that carries each vertex
  nodes: Int32Array;
  indices: Uint16Array | Uint32Array;
  // sRGB texels the mesh is drawn with, an index into the textures given with the meshes
  texture?: number;
  // Linear, over the texels
  color: readonly [number, number, number];
}

/** RGBA8 texels, sRGB, rows top to bottom. */
export interface ShardTexture {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** How finely a model is cut. */
export interface ShardCut {
  // Metres: the edge of a cube as large as a shard is on the mean
  size: number;
  // No more shards than this: a model too large for them breaks into larger ones
  most: number;
}

/**
 * The boxes a model breaks into, in its rest pose: together they fill its outline, each carried
 * by one of the model's nodes until it breaks.
 */
export interface ShardPattern {
  count: number;
  // xyz each, metres
  centers: Float32Array;
  // Quaternions, xyzw each
  rotations: Float32Array;
  // xyz each, metres
  halfExtents: Float32Array;
  // m³
  volumes: Float32Array;
  nodes: Int32Array;
  // What the model shows there: sRGB, 0xRRGGBB
  colors: Uint32Array;
}
