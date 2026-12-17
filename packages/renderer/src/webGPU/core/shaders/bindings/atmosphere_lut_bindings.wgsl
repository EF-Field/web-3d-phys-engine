// Needs core/atmosphere_types.wgsl. Layout: AtmosphereLUTs' kernels, each its own ('auto').

@group(0) @binding(0) var<uniform> atmosphere: Atmosphere;
@group(0) @binding(1) var lut_sampler: sampler;
@group(0) @binding(2) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var multiscattering_lut: texture_2d<f32>;
@group(0) @binding(4) var output: texture_storage_2d<rgba16float, write>;
// The key light's reference atmosphere (renderer/sceneEnvironment.ts KEY_LIGHT_REFERENCE)
@group(0) @binding(5) var<uniform> reference_atmosphere: Atmosphere;
// Sunlight at the observer: [0] through the atmosphere, [1] through the reference
@group(0) @binding(6) var<storage, read_write> key_light: array<vec4<f32>, 2>;
