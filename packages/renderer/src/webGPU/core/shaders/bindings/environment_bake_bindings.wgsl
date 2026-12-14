// Needs core/atmosphere_types.wgsl. Layout: EnvironmentBakePass's, one group per entry point
// ('auto'): the source faces, the mip chain and prefilter, and the spherical harmonics.

@group(0) @binding(0) var equirect: texture_2d<f32>;
@group(0) @binding(1) var<uniform> atmosphere: Atmosphere;
@group(0) @binding(2) var sky_view_lut: texture_2d<f32>;
@group(0) @binding(3) var lut_sampler: sampler;
@group(0) @binding(0) var source_cube: texture_cube<f32>;
@group(0) @binding(1) var linear_sampler: sampler;
@group(0) @binding(0) var sh_source: texture_2d_array<f32>;
@group(0) @binding(1) var<storage, read_write> sh_out: array<vec4<f32>, 4>;
