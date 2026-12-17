// Needs core/aerial_perspective_types.wgsl. Layout: AerialPerspectiveStage's volume kernel ('auto').

@group(0) @binding(0) var<uniform> aerial: AerialPerspective;
@group(0) @binding(1) var lut_sampler: sampler;
@group(0) @binding(2) var transmittance_lut: texture_2d<f32>;
@group(0) @binding(3) var multiscattering_lut: texture_2d<f32>;
// Per froxel: rgb the light the air scatters toward the camera from it to the camera, a the
// mean transmittance over that distance
@group(0) @binding(4) var aerial_volume_out: texture_storage_3d<rgba16float, write>;
