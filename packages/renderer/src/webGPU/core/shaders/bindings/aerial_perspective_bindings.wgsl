// Needs core/aerial_perspective_types.wgsl. Layout: AerialPerspectiveStage's apply draw; group 3
// is the shading frame group (bindings/shading_frame_bindings.wgsl).

@group(0) @binding(0) var<uniform> aerial: AerialPerspective;
@group(0) @binding(1) var aerial_volume: texture_3d<f32>;
@group(0) @binding(2) var aerial_sampler: sampler;
