// Needs core/field_medium_types.wgsl. Layout: FieldMediumStage's march, group 0; group 3 is the
// shading frame group (bindings/shading_frame_bindings.wgsl).

@group(0) @binding(0) var<uniform> medium: FieldMedium;
// Per cell: rgb the flow at its centre (m/s), a its extinction (1/m)
@group(0) @binding(1) var medium_volume: texture_3d<f32>;
@group(0) @binding(2) var medium_volume_sampler: sampler;
// The cloud noise's detail volume (renderer/passes/CloudNoise.ts) and its repeating sampler
@group(0) @binding(3) var medium_detail: texture_3d<f32>;
@group(0) @binding(4) var medium_detail_sampler: sampler;
