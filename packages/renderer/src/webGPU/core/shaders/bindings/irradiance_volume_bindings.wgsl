// Needs core/irradiance_volume_types.wgsl. Layout: InstanceStage's group 1.

@group(1) @binding(8) var<uniform> irradiance_volume: IrradianceVolume;
@group(1) @binding(9) var irradiance_volume_map: texture_3d<f32>;
