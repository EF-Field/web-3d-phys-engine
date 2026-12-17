// Needs core/sky_types.wgsl. Layout: SkyStage's.

@group(0) @binding(0) var<uniform> sky: SkyUniforms;
// Mip 0 of the bake's source cubemap, before the IBL's prefiltering
@group(0) @binding(1) var sky_map: texture_cube<f32>;
@group(0) @binding(2) var sky_view_lut: texture_2d<f32>;
@group(0) @binding(3) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(4) var lut_sampler: sampler;
// The cloud stage's clouds over the view (bindings/cloud_bindings.wgsl cloud_out), half size
@group(0) @binding(5) var cloud_map: texture_2d<f32>;
