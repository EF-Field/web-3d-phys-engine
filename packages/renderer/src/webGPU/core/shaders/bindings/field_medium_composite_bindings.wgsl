// Layout: FieldMediumStage's composite, group 0; group 3 is the shading frame group.

// The march's target: rgb the light the medium scatters toward the camera, a its transmittance
@group(0) @binding(0) var medium_march: texture_2d<f32>;
@group(0) @binding(1) var medium_march_sampler: sampler;
