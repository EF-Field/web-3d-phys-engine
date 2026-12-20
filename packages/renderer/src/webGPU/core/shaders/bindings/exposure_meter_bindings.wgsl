// Needs core/exposure_meter_types.wgsl. Layout: ExposureMeterPass, group 0.

@group(0) @binding(0) var<uniform> exposure_meter: ExposureMeterParams;
// The HDR scene color, linear and not yet exposed
@group(0) @binding(1) var scene_color: texture_2d<f32>;
// The forward pass's stencil, which marks the characters' pixels: they alone are metered
@group(0) @binding(2) var character_mask: texture_2d<u32>;
@group(0) @binding(3) var<storage, read_write> exposure_histogram: array<atomic<u32>, EXPOSURE_METER_BINS>;
