// Needs core/atmosphere_types.wgsl. Layout: AtmosphereLUTs' kernels, each its own ('auto').

@group(0) @binding(0) var<uniform> atmosphere: Atmosphere;
@group(0) @binding(1) var lut_sampler: sampler;
@group(0) @binding(2) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var multiscattering_lut: texture_2d<f32>;
@group(0) @binding(4) var output: texture_storage_2d<rgba16float, write>;
