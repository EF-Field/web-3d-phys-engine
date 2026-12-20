// One view an instance cull set is culled against (InstanceCullStage packs it)

struct CullView {
  // Inward clip planes (xyz normal, w offset): left, right, bottom, top, depth 0, depth 1
  planes: array<vec4f, 6>,
  // The view-projection's fourth row: a point's clip w, its depth under a perspective
  clip_w: vec4f,
  // A sphere's radius times this over its clip w is its size on the target, in pixels
  pixel_scale: f32,
  // Spheres smaller than this many pixels are left out
  min_pixels: f32,
  count: u32,
  _pad0: u32,
}

// drawIndexedIndirect's arguments as words, per draw
const CULL_ARGS_WORDS: u32 = 5u;
const CULL_ARGS_INSTANCE_COUNT: u32 = 1u;
// vec4 rows of one MESH_INSTANCE record
const CULL_RECORD_ROWS: u32 = 4u;
