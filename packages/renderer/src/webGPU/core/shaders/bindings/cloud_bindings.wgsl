// Needs core/cloud_types.wgsl. Layout: CloudStage's march kernel ('auto').

@group(0) @binding(0) var<uniform> clouds: Clouds;
// Linear and repeating: the noise tiles over the sky
@group(0) @binding(1) var noise_sampler: sampler;
@group(0) @binding(2) var cloud_shape: texture_3d<f32>;
@group(0) @binding(3) var cloud_detail: texture_3d<f32>;
@group(0) @binding(4) var cloud_weather: texture_2d<f32>;
@group(0) @binding(5) var lut_sampler: sampler;
@group(0) @binding(6) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(7) var multiscattering_lut: texture_2d<f32>;
@group(0) @binding(8) var sky_view_lut: texture_2d<f32>;
@group(0) @binding(9) var aerial_volume: texture_3d<f32>;
// Last frame's clouds, read through lut_sampler
@group(0) @binding(10) var cloud_history: texture_2d<f32>;
// rgb: the light the clouds and the air in front of them send toward the camera; a: the share
// of what lies behind that gets through the clouds
@group(0) @binding(11) var cloud_out: texture_storage_2d<rgba16float, write>;
