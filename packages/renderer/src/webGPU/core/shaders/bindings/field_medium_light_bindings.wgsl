// Needs core/field_medium_types.wgsl. Layout: FieldMediumStage's light kernel, 'auto'.

@group(0) @binding(0) var<uniform> medium: FieldMedium;
// Per cell: rgb the flow at its centre (m/s), a its extinction (1/m)
@group(0) @binding(1) var medium_volume: texture_3d<f32>;
@group(0) @binding(2) var medium_volume_sampler: sampler;
// Per cell: the optical depth of the grid's matter from its centre, r toward the key light,
// g straight up, b straight down
@group(0) @binding(3) var medium_light_out: texture_storage_3d<rgba16float, write>;
