// Needs core/field_medium_types.wgsl. Layout: FieldMediumStage's volume kernel, 'auto'.

@group(0) @binding(0) var<uniform> medium: FieldMedium;
// The simulation's whole state (renderer compute/fields), every field `dims.w` floats
@group(0) @binding(1) var<storage, read> field_state: array<f32>;
// Per cell: rgb the flow at its centre (m/s), a its extinction (1/m)
@group(0) @binding(2) var medium_volume_out: texture_storage_3d<rgba16float, write>;
