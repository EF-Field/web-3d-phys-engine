// Needs core/depth_of_field_types.wgsl. Layout: DepthOfFieldPass, group 0; each step binds what
// its entry point reads.

@group(0) @binding(0) var<uniform> depth_of_field: DepthOfFieldParams;
// Prefilter
@group(0) @binding(1) var scene_color: texture_2d<f32>;
// Prefilter and composite: the forward pass's depth
@group(0) @binding(2) var scene_depth: texture_depth_2d;
// Gather: the prefilter's output, rgb the scene, a its signed circle radius
@group(0) @binding(3) var half_scene: texture_2d<f32>;
// Composite: the gather's two outputs
@group(0) @binding(4) var far_field: texture_2d<f32>;
@group(0) @binding(5) var near_field: texture_2d<f32>;
@group(0) @binding(6) var linear_clamp: sampler;
